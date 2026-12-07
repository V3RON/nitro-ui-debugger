#include "core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "JsSession.hpp"

#include "core/Json.hpp"

#include <atomic>
#include <future>
#include <mutex>
#include <stdexcept>
#include <utility>
#include <vector>

namespace nitrodebugger {

namespace {

/** What `sendBlob` has collected for the handler now running on this thread. */
struct PendingReply {
  const void* session;
  std::vector<std::vector<uint8_t>> blobs;
};

thread_local PendingReply* running = nullptr;

class Running {
public:
  explicit Running(PendingReply& reply) : _previous(std::exchange(running, &reply)) {}
  ~Running() { running = _previous; }

private:
  PendingReply* const _previous;
};

/** Answers one request exactly once, also when its task is destroyed without having run. */
class Answer {
public:
  explicit Answer(Responder respond) : _respond(std::move(respond)) {}
  ~Answer() { send(Result::failure(ErrorCode::TargetUnavailable, "the JS runtime dropped the request")); }

  void send(Result result) {
    if (!_sent.exchange(true)) _respond(std::move(result));
  }

private:
  const Responder _respond;
  std::atomic<bool> _sent{false};
};

Result runtimeGone() {
  return Result::failure(ErrorCode::TargetUnavailable, "the JS runtime was destroyed");
}

/** The channels opened for one reply, which are reset again unless their blobs are sent. */
class ReplyChannels {
public:
  ReplyChannels() = default;
  ~ReplyChannels() {
    for (const auto& channel : _channels) {
      if (channel.abort) channel.abort(); // a destructor must not throw
    }
  }

  ReplyChannels(const ReplyChannels&) = delete;
  ReplyChannels& operator=(const ReplyChannels&) = delete;

  bool open(BlobSink& sink, const Request& request, size_t count) {
    _channels.reserve(count);
    while (_channels.size() < count) {
      auto channel = sink.open(request);
      if (!channel) return false;
      _channels.push_back(std::move(*channel));
    }
    return true;
  }

  std::vector<std::string> ids() const {
    std::vector<std::string> ids;
    for (const auto& channel : _channels) ids.push_back(channel.id);
    return ids;
  }

  /** Writes one blob into each channel. The reply naming them must follow. */
  void send(std::vector<std::vector<uint8_t>> blobs) {
    for (size_t i = 0; i < _channels.size(); i++) _channels[i].send(std::move(blobs[i]));
    _channels.clear();
  }

private:
  std::vector<BlobChannel> _channels;
};

} // namespace

struct JsSession::State {
  explicit State(std::shared_ptr<BlobSink> blobs) : blobs(std::move(blobs)) {}

  std::atomic<bool> ended{false};
  /**
   * Held while `ended` is set, and while a reply that names channels goes out: such
   * a reply is either sent before the runtime ends or its channels are reset.
   */
  std::mutex replying;
  const std::shared_ptr<BlobSink> blobs;

  /** JS thread: runs the handler and answers with what it returned or threw. */
  template <typename Call>
  void run(const Call& call, const Request& request, Answer& answer) {
    try {
      PendingReply reply{this, {}};
      std::string json;
      {
        const Running scope(reply);
        json = call(request.method, request.params);
      }
      // Channels are opened only for a handler that returned, so a thrown one leaves none behind.
      if (reply.blobs.empty()) return answer.send(Result::success(std::move(json)));
      answerWithBlobs(request, std::move(json), std::move(reply.blobs), answer);
    } catch (const std::exception& error) {
      // SPEC-GAP: §6.4 does not say how a JS handler picks an error code. As in the C ABI (C.1), a message
      // starting with `<Code>: ` picks it; anything else is Internal.
      answer.send(Result::failureFromText(error.what()));
    } catch (...) {
      answer.send(Result::failure(ErrorCode::Internal, "the handler threw"));
    }
  }

  /** Answers with a channel for each blob, or with an error that leaves no channel open. */
  void answerWithBlobs(const Request& request, std::string json, std::vector<std::vector<uint8_t>> bytes,
                       Answer& answer) {
    if (ended) return answer.send(runtimeGone());
    // The core replaces a result that is not JSON with an error, which would name no channel.
    if (!json::isValid(json)) return answer.send(Result::success(std::move(json)));

    // The core replaces an oversized reply too. Checked before any channel is open, so the widest number
    // and channel ids stand in for the request's id, which the core keeps, and for the ids to come.
    const Result widest = Result::success(json, std::vector<std::string>(bytes.size(), std::string(32, '0')));
    if (json::response("-9223372036854775808", widest).size() > kMaxMessageBytes) {
      return answer.send(Result::failure(ErrorCode::Internal, "the response is larger than 1 MiB"));
    }

    ReplyChannels channels;
    if (!channels.open(*blobs, request, bytes.size())) {
      return answer.send(Result::failure(ErrorCode::Internal, "could not open a channel for a blob"));
    }
    Result result = Result::success(std::move(json), channels.ids());

    const std::lock_guard lock(replying);
    if (ended) return answer.send(runtimeGone());
    channels.send(std::move(bytes));
    answer.send(std::move(result));
  }
};

JsSession::JsSession(Core& core, std::shared_ptr<BlobSink> blobs)
    : _core(core), _state(std::make_shared<State>(std::move(blobs))), _generation(core.runtimeCreated()) {}

JsSession::~JsSession() {
  // So a task already queued on the JS thread does not start a handler, and one that is running
  // sends no channel.
  {
    const std::lock_guard lock(_state->replying);
    _state->ended = true;
  }
  // Drops this runtime's handlers and listeners, and with them the JS functions they hold.
  _core.runtimeDestroyed(_generation);
}

void JsSession::registerDomain(const std::string& name, JsHandler handler) {
  const auto call = std::make_shared<const decltype(handler.call)>(std::move(handler.call));
  // The core holds this closure, so it captures the state and never the session.
  Handler serve = [state = _state, post = std::move(handler.post), call](const Request& request, Responder respond) {
    const auto answer = std::make_shared<Answer>(std::move(respond));
    const bool posted = post([state, call, request, answer] {
      if (state->ended) return answer->send(runtimeGone());
      state->run(*call, request, *answer);
    });
    if (!posted) answer->send(runtimeGone());
  };
  // SPEC-GAP: the JS signature has no version, so JS domains are version 1, as C ABI domains are.
  if (!_core.registerJsDomain(_generation, name, 1, std::move(serve))) {
    throw std::runtime_error("cannot register the domain \"" + name + "\": the name is invalid, reserved or already taken");
  }
}

void JsSession::emit(const std::string& domain, const std::string& event, const std::string& json) {
  if (_core.emitFromRuntime(_generation, domain, event, json)) return;
  // The core dropped it. Being disconnected is expected; arguments it never accepts are a programming error.
  const std::string refused = "cannot emit \"" + domain + "." + event + "\": ";
  if (!isValidDomainName(domain) || domain == "Device" || domain == "Target" || domain == "Hub" || event.empty()) {
    throw std::runtime_error(refused + "the domain name is invalid or the debugger's own, or the event name is empty");
  }
  if (!json::isValid(json)) throw std::runtime_error(refused + "the params are not valid JSON");
}

int JsSession::sendBlob(const uint8_t* data, size_t size) {
  if (running == nullptr || running->session != _state.get()) {
    throw std::runtime_error("sendBlob works only while a handler of this session's domains is running");
  }
  if (!_state->blobs) throw std::runtime_error("sendBlob: binary channels are not available");
  if (data == nullptr && size > 0) throw std::runtime_error("sendBlob: the ArrayBuffer is detached");
  if (running->blobs.size() >= kMaxBlobsPerReply) {
    throw std::runtime_error("sendBlob: one reply carries at most " + std::to_string(kMaxBlobsPerReply) + " blobs");
  }
  running->blobs.emplace_back(data, data + size);
  return static_cast<int>(running->blobs.size()) - 1;
}

void JsSession::setEnabledListener(const std::string& domain, EnabledListener listener) {
  _core.setJsEnabledListener(_generation, domain, std::move(listener));
}

std::string coreState(Core& core, std::chrono::milliseconds timeout) {
  // The answer comes on the routing thread, which cannot wait for itself.
  if (core.routingThread().isCurrent()) return "null";
  const auto answer = std::make_shared<std::promise<std::string>>();
  auto state = answer->get_future();
  core.call("Device.state", std::nullopt, [answer](const Result& result) {
    answer->set_value(result.ok() ? result.json : "null");
  });
  // SPEC-GAP: `state()` is synchronous and the core answers asynchronously. The wait is bounded, so a
  // native handler stuck on the routing thread cannot hang the JS thread.
  if (state.wait_for(timeout) != std::future_status::ready) return "null";
  return state.get();
}

} // namespace nitrodebugger

#endif

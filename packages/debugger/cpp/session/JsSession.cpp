#include "core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "JsSession.hpp"

#include "core/Json.hpp"

#include <atomic>
#include <future>
#include <stdexcept>
#include <utility>
#include <vector>

namespace nitrodebugger {

struct JsSession::State {
  explicit State(std::shared_ptr<BlobSink> blobs) : blobs(std::move(blobs)) {}

  std::atomic<bool> ended{false};
  const std::shared_ptr<BlobSink> blobs;
};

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

/** The reply with a channel for each blob. */
Result withChannels(BlobSink& sink, std::string json, std::vector<std::vector<uint8_t>> blobs) {
  // The core replaces a result that is not JSON with an error, which would name no channel.
  if (!json::isValid(json)) return Result::success(std::move(json));
  std::vector<std::string> channels;
  for (auto& bytes : blobs) {
    auto channel = sink.open(std::move(bytes));
    if (!channel) return Result::failure(ErrorCode::Internal, "could not open a channel for a blob");
    channels.push_back(std::move(*channel));
  }
  return Result::success(std::move(json), std::move(channels));
}

/** JS thread: runs the handler and answers with what it returned or threw. */
template <typename Call>
Result run(const void* session, BlobSink* sink, const std::atomic<bool>& ended, const Call& call, const Request& request) {
  try {
    PendingReply reply{session, {}};
    std::string json;
    {
      const Running scope(reply);
      json = call(request.method, request.params);
    }
    // Channels are opened only for a handler that returned, so a thrown one leaves none behind.
    if (reply.blobs.empty()) return Result::success(std::move(json));
    if (ended) return runtimeGone();
    return withChannels(*sink, std::move(json), std::move(reply.blobs));
  } catch (const std::exception& error) {
    // SPEC-GAP: §6.4 does not say how a JS handler picks an error code. As in the C ABI (C.1), a message
    // starting with `<Code>: ` picks it; anything else is Internal.
    return Result::failureFromText(error.what());
  } catch (...) {
    return Result::failure(ErrorCode::Internal, "the handler threw");
  }
}

} // namespace

JsSession::JsSession(Core& core, std::shared_ptr<BlobSink> blobs)
    : _core(core), _state(std::make_shared<State>(std::move(blobs))), _generation(core.runtimeCreated()) {}

JsSession::~JsSession() {
  // So a task already queued on the JS thread does not start a handler.
  _state->ended = true;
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
      answer->send(run(state.get(), state->blobs.get(), state->ended, *call, request));
    });
    if (!posted) answer->send(runtimeGone());
  };
  // SPEC-GAP: the JS signature has no version, so JS domains are version 1, as C ABI domains are.
  if (!_core.registerJsDomain(_generation, name, 1, std::move(serve))) {
    throw std::runtime_error("cannot register the domain \"" + name + "\": the name is invalid, reserved or already taken");
  }
}

void JsSession::emit(const std::string& domain, const std::string& event, const std::string& json) {
  _core.emitFromRuntime(_generation, domain, event, json);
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

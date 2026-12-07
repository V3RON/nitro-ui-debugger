#include "core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "NativeApi.hpp"

#include "core/Json.hpp"
#include "session/JsSession.hpp"
#include "session/ReplyChannels.hpp"

#include <map>
#include <mutex>
#include <utility>

namespace nitrodebugger {

struct NativeApi::State {
  struct Reply {
    Request request;
    Responder respond;
    std::vector<std::vector<uint8_t>> blobs;
  };

  std::mutex mutex;
  // Guarded by `mutex`. Tickets, not pointers, so a second reply finds nothing.
  std::map<uint64_t, Reply> waiting;
  uint64_t next = 1;

  uint64_t add(Reply reply) {
    const std::lock_guard lock(mutex);
    const uint64_t ticket = next++;
    waiting.emplace(ticket, std::move(reply));
    return ticket;
  }

  std::optional<Reply> take(uint64_t ticket) {
    const std::lock_guard lock(mutex);
    const auto found = waiting.find(ticket);
    if (found == waiting.end()) return std::nullopt;
    Reply reply = std::move(found->second);
    waiting.erase(found);
    return reply;
  }
};

NativeApi::NativeApi(Core& core, std::shared_ptr<BlobSink> blobs)
    : _core(core), _blobs(std::move(blobs)), _state(std::make_shared<State>()) {}

NativeApi& NativeApi::shared() {
  static NativeApi* const api = new NativeApi(Core::shared(), makeBlobSink(Core::shared()));
  return *api;
}

bool NativeApi::registerDomain(const std::string& name, Handler handler) {
  if (!handler || isReservedDomainName(name)) return false;
  // As in the C ABI, there is no version to pass: native domains are version 1.
  return _core.registerDomain(name, 1, [state = _state, handler = std::move(handler)](const Request& request, Responder respond) {
    const uint64_t ticket = state->add({request, std::move(respond), {}});
    handler(request.method, request.params, ticket);
  });
}

bool NativeApi::unregisterDomain(const std::string& name) {
  return !isReservedDomainName(name) && _core.unregisterDomain(name);
}

void NativeApi::emit(const std::string& domain, const std::string& event, const std::optional<std::string>& params) {
  _core.emit(domain, event, params);
}

bool NativeApi::isEnabled(const std::string& domain) {
  return _core.isEnabled(domain);
}

void NativeApi::setEnabledListener(const std::string& domain, EnabledListener listener) {
  if (!isReservedDomainName(domain)) _core.setEnabledListener(domain, std::move(listener));
}

int NativeApi::addBlob(uint64_t reply, std::vector<uint8_t> bytes) {
  const std::lock_guard lock(_state->mutex);
  const auto found = _state->waiting.find(reply);
  if (found == _state->waiting.end()) return -1;
  auto& blobs = found->second.blobs;
  if (blobs.size() >= JsSession::kMaxBlobsPerReply) return -1;
  blobs.push_back(std::move(bytes));
  return static_cast<int>(blobs.size()) - 1;
}

void NativeApi::succeed(uint64_t reply, std::string json) {
  auto pending = _state->take(reply);
  if (!pending) return;
  const Responder& respond = pending->respond;
  // The core replaces a result that is not JSON with an error, which would name no channel.
  if (pending->blobs.empty() || !json::isValid(json)) return respond(Result::success(std::move(json)));
  // It replaces an oversized reply too.
  if (!replyFits(json, pending->blobs.size())) {
    return respond(Result::failure(ErrorCode::Internal, "the response is larger than 1 MiB"));
  }
  ReplyChannels channels;
  if (!_blobs || !channels.open(*_blobs, pending->request, pending->blobs.size())) {
    return respond(Result::failure(ErrorCode::Internal, "could not open a channel for a blob"));
  }
  Result result = Result::success(std::move(json), channels.ids());
  channels.send(std::move(pending->blobs));
  respond(std::move(result));
}

void NativeApi::fail(uint64_t reply, const std::string& message) {
  const auto pending = _state->take(reply);
  // Blobs of a failed reply go nowhere: no channel was opened for them.
  if (pending) pending->respond(Result::failureFromText(message));
}

} // namespace nitrodebugger

#endif

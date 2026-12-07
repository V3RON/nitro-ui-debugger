// One JS runtime's side of the core (SPEC §6.3, §6.4), without a JS engine in it:
// HybridDebugSession supplies the JSI parts, the host tests fake them.
#pragma once

#include "BlobSink.hpp"
#include "core/Core.hpp"

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>

namespace nitrodebugger {

/** How a session reaches one JS domain handler: the hop to the JS thread, and the call made there. */
struct JsHandler {
  /**
   * Queues `task` on the JS thread; never runs it inline and never blocks. False
   * if the runtime is gone. A queued task may be destroyed without having run.
   */
  std::function<bool(std::function<void()> task)> post;
  /** Calls the handler. JS thread only. Throws a std::exception carrying the JS error's message. */
  std::function<std::string(const std::string& method, const std::string& params)> call;
};

/**
 * Lives as long as its runtime: the constructor announces the runtime and the
 * destructor ends it. All methods but the destructor are called on the JS thread.
 */
class JsSession {
public:
  /** The most channels one side of a link keeps open (SPEC §5.4). */
  static constexpr size_t kMaxBlobsPerReply = 64;

  JsSession(Core& core, std::shared_ptr<BlobSink> blobs);
  /** Any thread (SPEC §6.3). Never calls into JS. */
  ~JsSession();

  JsSession(const JsSession&) = delete;
  JsSession& operator=(const JsSession&) = delete;

  int generation() const { return _generation; }

  /** Throws std::runtime_error if the name is invalid, reserved or taken. */
  void registerDomain(const std::string& name, JsHandler handler);
  /**
   * Best effort: dropped while disconnected, or if the message is over 1 MiB. Throws
   * std::runtime_error for an invalid or built-in domain name, an empty event name
   * or params that are not JSON.
   */
  void emit(const std::string& domain, const std::string& event, const std::string& json);
  /**
   * Copies the bytes for the reply of the handler now running and returns their
   * index in its `channels[]`. Throws std::runtime_error outside such a handler.
   */
  int sendBlob(const uint8_t* data, size_t size);
  /** `listener` is called on the routing thread, so it only schedules work. */
  void setEnabledListener(const std::string& domain, EnabledListener listener);

private:
  struct State;

  Core& _core;
  /** Shared with the handlers' queued tasks, which can outlive the session. */
  const std::shared_ptr<State> _state;
  const int _generation;
};

/** `Device.state` as JSON; `null` if the routing thread does not answer within `timeout`. */
std::string coreState(Core& core, std::chrono::milliseconds timeout = std::chrono::seconds(1));

} // namespace nitrodebugger

// Values shared by the core, its native domains and the JS domains.
#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nitrodebugger {

inline constexpr int kProtocolVersion = 1;
inline constexpr int kLinkVersion = 1;
/** The largest JSON message the core sends or accepts (SPEC §5.1). */
inline constexpr size_t kMaxMessageBytes = 1024 * 1024;
/** Above this size the socket is closed with 1009 (SPEC §5.1). */
inline constexpr size_t kMaxFrameBytes = 16 * 1024 * 1024;
/** How often an open socket that owes no pong is pinged (SPEC §5.1). `HEARTBEAT_INTERVAL_MS` in packages/protocol. */
inline constexpr std::chrono::milliseconds kHeartbeatInterval{2'000};
/** After this many intervals without a pong the socket is dead. `HEARTBEAT_MAX_MISSED_PONGS`. */
inline constexpr int kHeartbeatMaxMissedPongs = 3;
/** The close code for such a socket. `CLOSE_HEARTBEAT_TIMEOUT`. */
inline constexpr uint16_t kCloseHeartbeatTimeout = 4002;
/** How long a `call` waits for its reply (SPEC §7.5). */
inline constexpr std::chrono::milliseconds kCallTimeout{10'000};

enum class ErrorCode { TargetUnavailable, MethodNotFound, InvalidParams, Timeout, Internal };

std::string_view errorCodeName(ErrorCode code);

struct Error {
  /** An ErrorCode name. Errors from the hub are passed through as they came. */
  std::string code;
  std::string message;
};

/** The outcome of a request. */
struct Result {
  std::string json = "null";
  std::optional<Error> error;
  /** Link channel ids the message refers to (SPEC §5.2). */
  std::vector<std::string> channels;

  bool ok() const { return !error.has_value(); }

  static Result success(std::string json = "null", std::vector<std::string> channels = {});
  static Result failure(ErrorCode code, std::string message);
  /** Reads `<Code>: <message>`; any other text is an `Internal` error. */
  static Result failureFromText(std::string_view text);
};

struct Request {
  /** The full `Domain.method`. */
  std::string method;
  /** Raw JSON; `null` when the request had no params. */
  std::string params;
  /** Channels the sender opened, to accept with `Core::acceptChannel`. */
  std::vector<std::string> channels;
  /** The socket the request came from; 0 for a `call` made on this device. */
  uint64_t connection = 0;
};

/** Answers one request. Safe from any thread; only the first call counts. */
using Responder = std::function<void(Result)>;

/**
 * Serves a domain. Called on the routing thread, so it must not block.
 *
 * Native domains and JS domains share this shape. A JS handler or enabled
 * listener (the DebugSession HybridObject) only schedules the call on the JS
 * thread and returns: the core waits for it to return when the runtime ends.
 */
using Handler = std::function<void(const Request&, Responder)>;

using EventListener = std::function<void(const std::string& event, const std::string& params)>;
using EnabledListener = std::function<void(bool enabled)>;
using Completion = std::function<void(const Result&)>;

} // namespace nitrodebugger

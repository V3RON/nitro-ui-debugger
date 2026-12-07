// How the core reaches the network. Platforms implement Transport (T5, T6); the
// binary link (T4) implements LinkLayer. The core itself never opens a socket.
#pragma once

#include "Channel.hpp"

#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger {

/**
 * One open socket. All methods are thread-safe and must not block.
 *
 * `sendText` and `sendBinary` must not call back into the Core before they
 * return: the core may hold its lock around them. `close` may.
 *
 * Lock order: never call into the Core while holding a lock that `sendText`,
 * `sendBinary` or `connected` also take. The core calls `sendText` under its own
 * lock, so the opposite order deadlocks.
 */
class Transport {
public:
  virtual ~Transport() = default;
  virtual void sendText(std::string text) = 0;
  virtual void sendBinary(std::vector<uint8_t> frame) = 0;
  virtual void close(uint16_t code, const std::string& reason) = 0;

  /**
   * Sends a WebSocket ping. A socket under a link must implement it, since the
   * link measures what is unsent by the pongs (SPEC §5.4) and tells a dead
   * socket by their absence (§5.1):
   * - the ping goes out after every message passed to `sendText` and
   *   `sendBinary` before it, and is never dropped while the socket is open;
   * - every pong is reported with `Core::transportPong`. A missed one can leave
   *   bulk data stopped for the rest of the connection.
   * Like the two above it must not call back into the Core before it returns.
   */
  // SPEC-GAP: §5.4 does not say what a socket that refuses a ping does. The TypeScript adapter
  // retries on `drain`; this link has no such signal, so the transport queues the ping itself.
  // The default only records that there is no ping, which the link logs as an error.
  virtual void sendPing(const std::string& /*payload*/) { _lacksPing = true; }
  /** True once the default `sendPing` ran: this socket cannot be acknowledged. */
  bool lacksPing() const { return _lacksPing; }
  /**
   * False where the platform cannot put a payload on a ping and can only say
   * that a ping it sent was answered (`URLSessionWebSocketTask`). Then report
   * only those answers, one per ping, with no payload.
   */
  virtual bool pingCarriesPayload() const { return true; }

private:
  std::atomic<bool> _lacksPing{false};
};

/**
 * Lock order, as for Transport: never call into the Core while holding a lock
 * that `sendText`, `sendBinary` or `connected` also take, including the ones of
 * the wrapper `connected` returns.
 */
class LinkLayer {
public:
  virtual ~LinkLayer() = default;
  /**
   * A socket opened. Returns the transport the core writes its JSON to: `raw`,
   * or a wrapper that schedules text against bulk data. Called before `hello`,
   * on the thread that reported the socket; the same rules as Transport apply.
   */
  virtual std::shared_ptr<Transport> connected(uint64_t connection, std::shared_ptr<Transport> raw) = 0;
  /** A binary frame arrived. Routing thread. */
  virtual void binary(uint64_t connection, std::vector<uint8_t> frame) = 0;
  /** The socket is gone. Routing thread. */
  virtual void disconnected(uint64_t connection) = 0;
  /** A pong arrived. Routing thread. */
  virtual void pong(uint64_t /*connection*/, std::optional<std::string> /*payload*/) {}
  /** A new channel on that socket, or null if there can be none now. Any thread. */
  virtual std::shared_ptr<Channel> openChannel(uint64_t /*connection*/) { return nullptr; }
  /** The channel of this id that the peer opened, once, or null. Any thread. */
  virtual std::shared_ptr<Channel> acceptChannel(uint64_t /*connection*/, const std::string& /*id*/) {
    return nullptr;
  }
  /** The Core is going away: the routing thread must not be used again. */
  virtual void shutdown() {}
};

} // namespace nitrodebugger

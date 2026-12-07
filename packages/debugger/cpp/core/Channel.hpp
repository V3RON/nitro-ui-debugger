// One binary channel of the link (SPEC §5.4), as a native domain sees it. The
// link implements it (cpp/link); a handler gets one from Core::openChannel or
// Core::acceptChannel.
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nitrodebugger {

/** Why a channel stopped working: the reasons of the TypeScript link's LinkChannelError. */
enum class ChannelError { Aborted, Invalid, NotAccepted, Stalled, Closed, Stopped };

inline std::string_view channelErrorName(ChannelError error) {
  switch (error) {
    case ChannelError::Aborted: return "aborted";
    case ChannelError::Invalid: return "invalid";
    case ChannelError::NotAccepted: return "not-accepted";
    case ChannelError::Stalled: return "stalled";
    case ChannelError::Closed: return "closed";
    case ChannelError::Stopped: return "stopped";
  }
  return "aborted";
}

/** One chunk read from a channel, its end, or why it failed. */
struct ChannelRead {
  /** At most 64 KiB; empty at the end and on an error. */
  std::vector<uint8_t> bytes;
  bool end = false;
  std::optional<ChannelError> error;
};

/**
 * One channel. Every method is safe to call from any thread and never blocks.
 * Callbacks run on the core's routing thread, never inside the call that took
 * them; like handlers they must not block it. Once the Core is destroyed, calls
 * do nothing and callbacks are dropped without running.
 *
 * Dropping the object does not close the channel: `write` then `end` and let go
 * is how to send something. A channel frees one of the 64 slots only once both
 * sides ended it, so always finish with `end` or `abort`, also on a channel you
 * only read from. On a channel you only write to, call `stop` after `end`: the
 * peer then ends its direction without its user having to.
 */
class Channel {
public:
  /** No value means success. */
  using Done = std::function<void(std::optional<ChannelError>)>;
  using ReadDone = std::function<void(ChannelRead)>;

  virtual ~Channel() = default;

  /** What a message lists in `channels[]` to refer to this channel. */
  virtual const std::string& id() const = 0;
  /** How many bytes the peer's window takes right now. */
  virtual size_t credit() const = 0;
  /**
   * Takes ownership of `bytes` and sends them as the peer's credit allows, after
   * earlier writes. `done` runs once all of them are in the window, or with the
   * error that stopped them. The link holds the bytes until then, so wait for
   * `done` before producing more: that is the backpressure.
   */
  virtual void write(std::vector<uint8_t> bytes, Done done = {}) = 0;
  /** Runs `done` once `credit()` is above 0, or with why it never will be. */
  virtual void whenCredit(Done done) = 0;
  /** Ends the sending direction, after what was written. */
  virtual void end(Done done = {}) = 0;
  /** Resets the channel, both directions. */
  virtual void abort() = 0;
  /** Reads the next chunk. Reading is what returns credit to the peer. */
  virtual void read(ReadDone done) = 0;
  /**
   * Tells the peer to stop sending. Pending and later reads see the end. On a
   * channel from `openChannel` that no message has named yet, the peer is told
   * right after the message that does.
   */
  virtual void stop() = 0;
};

} // namespace nitrodebugger

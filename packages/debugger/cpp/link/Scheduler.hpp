// The send queue of one connection: packages/link/src/link/scheduler.ts, plus
// the acknowledgement accounting of its transport (src/adapters/bun-ws.ts).
// "Unsent" is bytes handed to the socket minus bytes the peer acknowledged by
// answering a ping, with one ping in flight at a time (SPEC §5.4). The
// heartbeat (SPEC §5.1) uses the same ping, and adds none while one is in flight.
#pragma once

#include "Stream.hpp"

#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace nitrodebugger::wire {

/** Bulk data is not pulled while this much is unacknowledged. */
inline constexpr size_t kUnsentMark = 256 * 1024;
/** Bulk data gets one turn after this much priority traffic. */
inline constexpr size_t kPriorityShare = 64 * 1024;

/** One thing to hand to the socket, in order. */
struct Outbound {
  enum class Kind { Text, Binary, Ping };
  Kind kind;
  /** The message of a Text, or the payload of a Ping. */
  std::string text;
  std::vector<uint8_t> bytes;
};

class Scheduler {
public:
  /** `pingCarriesPayload` is false where a pong only says "your ping arrived" (iOS). */
  explicit Scheduler(bool pingCarriesPayload) : _pingCarriesPayload(pingCarriesPayload) {}

  void text(std::string text);
  void binary(std::vector<uint8_t> bytes);
  /** A channel's OPEN: its data waits until this one is handed over. */
  void open(std::shared_ptr<Stream> stream, std::vector<uint8_t> bytes);
  /** A channel's RESET: its slot frees once this one is handed over. */
  void reset(std::shared_ptr<Stream> stream, std::vector<uint8_t> bytes);
  void addBulk(std::shared_ptr<Stream> stream);
  void removeBulk(Stream& stream);

  /** Moves everything that may go now to the outbox. */
  void pump();
  /** Pings unless a ping is in flight, whether or not bytes wait to be acknowledged. */
  void ping();
  /** A pong. True if it answered the ping in flight. */
  bool pong(const std::optional<std::string>& payload);
  size_t unsentBytes() const { return _closed ? 0 : static_cast<size_t>(_sent - _acked); }
  std::vector<Outbound> takeOutbox();
  void close();

private:
  enum class Hook { None, Open, Reset };
  struct Priority {
    Outbound message;
    std::shared_ptr<Stream> stream;
    Hook hook = Hook::None;
  };
  struct Unacknowledged {
    uint64_t end;
    std::shared_ptr<Stream> stream;
  };

  void queue(Priority priority);
  void sendPriority();
  void sendBulk();
  void transmit(Outbound message, size_t size);
  /** Pings if bytes wait to be acknowledged. */
  void probe();

  const bool _pingCarriesPayload;
  std::deque<Priority> _priority;
  std::deque<std::shared_ptr<Stream>> _ring;
  std::vector<Outbound> _outbox;
  size_t _prioritySinceBulk = 0;
  uint64_t _sent = 0;
  uint64_t _acked = 0;
  std::optional<uint64_t> _probe;
  /** Counts pinged and not yet acknowledged; a re-asked probe leaves its older ping here. */
  std::set<uint64_t> _outstanding;
  /** DATA messages the peer has not acknowledged, oldest first. */
  std::deque<Unacknowledged> _unacknowledged;
  bool _closed = false;
};

} // namespace nitrodebugger::wire

// One channel's state: packages/link/src/link/channel.ts, with callbacks in
// place of WHATWG streams.
#pragma once

#include "../core/Channel.hpp"
#include "Env.hpp"

#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger::wire {

class Link;

inline constexpr std::chrono::milliseconds kAcceptWait{30'000};
inline constexpr std::chrono::milliseconds kStallWait{60'000};

/** One DATA or END message on its way to the transport. */
struct BulkMessage {
  std::vector<uint8_t> bytes;
  size_t payload = 0;
  bool end = false;
};

class Stream : public std::enable_shared_from_this<Stream> {
public:
  Stream(Env& env, std::weak_ptr<Link> link, uint32_t number, std::string id, bool ownedByUs);

  const uint32_t number;
  const std::string id;
  const bool ownedByUs;

  /** Sends OPEN for our own channel, or starts the accept timer for the peer's. */
  void start();

  // ---- The user's side (see Channel) ----

  size_t credit() const;
  void write(std::vector<uint8_t> bytes, Channel::Done done);
  void whenCredit(Channel::Done done);
  void end(Channel::Done done);
  void abort();
  void read(Channel::ReadDone done);
  void stop();

  // ---- The link's and the scheduler's side ----

  /** True until `named`, on our own channel of a link that holds STOPs for that. */
  bool unnamed() const { return _unnamed; }
  /** A message that names this channel is queued: a held STOP follows it. */
  void named();

  void markAccepted();
  void openHanded();
  void resetHanded();
  bool hasNext() const { return !_queue.empty(); }
  std::optional<BulkMessage> takeNext();
  void handed(const BulkMessage& message);
  /** The peer acknowledged a DATA message. */
  void written();
  void transportMoved() { updateStall(); }

  void onData(const uint8_t* payload, size_t length);
  void onEnd();
  void onStop();
  void onCredit(std::optional<uint32_t> amount);
  void onReset(std::optional<ChannelError> reason);
  void closeWith(ChannelError error);

  /** The earlier of the accept and stall timers, if one is running. */
  std::optional<Deadline> deadline() const;
  /** Fires the timer `deadline` names. */
  void expire();

  bool inBulkRing = false;

private:
  struct Write {
    std::shared_ptr<const std::vector<uint8_t>> bytes;
    size_t offset = 0;
    Channel::Done done;
    bool end = false;
  };
  struct Item {
    std::shared_ptr<const std::vector<uint8_t>> source;
    size_t offset = 0;
    size_t length = 0;
    bool end = false;
  };

  void finish(Channel::Done done, std::optional<ChannelError> error);
  void finishRead(Channel::ReadDone done, ChannelRead read);
  void invalid(const std::string& rule);
  void fail(ChannelError error, std::optional<ChannelError> send);
  void failOutgoing(ChannelError error);
  void checkDone();
  void clearTimers();
  void dropQueuedData();
  void queueEnd();
  void addBulk();
  void advanceWrites();
  void take(Write& write, size_t length);
  void updateStall();
  void deliver();
  void store(const uint8_t* payload, size_t length);
  std::optional<std::vector<uint8_t>> takeChunk();
  void clearIncoming();
  void grant();
  void sendControl(std::vector<uint8_t> bytes);

  Env& _env;
  const std::weak_ptr<Link> _link;

  std::optional<ChannelError> _failure;
  bool _done = false;

  bool _openHanded;
  std::deque<Item> _queue;
  size_t _queuedBytes = 0;
  uint64_t _allowance;
  uint64_t _handed = 0;
  size_t _inFlight = 0;
  bool _endQueued = false;
  bool _endRequested = false;
  bool _endHanded = false;
  bool _stoppedByPeer = false;
  std::deque<Write> _writes;
  std::vector<Channel::Done> _creditWaiters;
  std::optional<Deadline> _stall;
  std::optional<Deadline> _accept;

  uint64_t _received = 0;
  uint64_t _granted = 0;
  uint64_t _readTotal = 0;
  std::deque<std::vector<uint8_t>> _inQueue;
  std::vector<uint8_t> _inTail;
  bool _inEnded = false;
  bool _stopSent = false;
  bool _unnamed = false;
  bool _stopHeld = false;
  bool _readClosed = false;
  std::deque<Channel::ReadDone> _reads;

  bool _resetQueued = false;
  bool _resetHanded = false;
  bool _resetReceived = false;
};

} // namespace nitrodebugger::wire

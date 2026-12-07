// The link over one connection: packages/link/src/link/index.ts. Pure state: it
// reads frames and pongs, and leaves what to send in its outbox.
#pragma once

#include "Scheduler.hpp"
#include "Stream.hpp"

#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger::wire {

/** Open channels per side. */
inline constexpr size_t kOpenLimit = 64;

class Link : public std::enable_shared_from_this<Link> {
public:
  struct Options {
    /** The side that dialed (the device, a tool) numbers its channels odd, the hub even. */
    bool dialing = true;
    /** False where a pong only says "your ping arrived" (iOS). */
    bool pingCarriesPayload = true;
    /**
     * Holds the STOP of a channel we opened until `named`. A peer answers STOP with END, and a channel
     * both sides ended is forgotten, accepted or not: a STOP ahead of the message that names the
     * channel could leave the peer with nothing to accept.
     */
    bool holdStopUntilNamed = false;
  };
  using Opened = std::function<void(std::shared_ptr<Stream>)>;

  /** `env` must outlive every call into the link and its streams. */
  static std::shared_ptr<Link> create(Env& env, Options options) {
    return std::shared_ptr<Link>(new Link(env, options));
  }

  /** A JSON message to send. */
  void text(std::string text) { _scheduler.text(std::move(text)); }
  /** A binary message sent as it is, in the priority lane. */
  void binary(std::vector<uint8_t> bytes) { _scheduler.binary(std::move(bytes)); }
  /** A binary frame from the peer. */
  void receive(const uint8_t* bytes, size_t length);
  void pong(const std::optional<std::string>& payload);
  /** Leaves a ping in the outbox after the next `pump` (SPEC §5.1). */
  void heartbeat() { _scheduler.heartbeat(); }

  /** A new channel now, or null: closed, 64 open, others waiting, or no numbers left. */
  std::shared_ptr<Stream> tryOpen();
  /** A new channel once there is room. `opened` gets null if the link closes first. */
  void open(Opened opened);
  /** The peer's channel of this id, once. Null if there is none to accept. */
  std::shared_ptr<Stream> accept(const std::string& id);

  bool holdsStops() const { return _holdStops; }
  /** True while a channel of ours waits to be named, so outgoing messages need looking at. */
  bool awaitsNames() const;
  /** The message just queued lists these in `channels[]`. */
  void named(const std::vector<std::string>& ids);

  /** The connection is gone: every channel fails with `Closed`. */
  void close();

  /** Moves what may be sent now into the outbox. Call it after anything else. */
  void pump() { _scheduler.pump(); }
  std::vector<Outbound> takeOutbox() { return _scheduler.takeOutbox(); }
  size_t unsentBytes() const { return _scheduler.unsentBytes(); }
  size_t openChannels() const { return _channels.size(); }

  /** When `expire` next has something to do. */
  std::optional<Time> nextDeadline() const;
  /** Fires the accept and stall timers that are due. */
  void expire();

  // ---- For the streams ----

  Scheduler& scheduler() { return _scheduler; }
  Deadline deadlineIn(std::chrono::milliseconds delay) { return Deadline{_env.now() + delay, _nextDeadlineOrder++}; }
  void streamDone(Stream& stream);

private:
  Link(Env& env, Options options)
      : _env(env), _scheduler(options.pingCarriesPayload), _ownParity(options.dialing ? 1 : 0),
        _nextOwn(options.dialing ? 1 : 2), _holdStops(options.holdStopUntilNamed) {}

  std::vector<std::shared_ptr<Stream>> streams() const;
  std::shared_ptr<Stream> openStream();
  void drainWaiters();
  void onOpen(uint32_t number, const uint8_t* payload, size_t length);
  bool isLate(uint32_t number) const;
  void warn(const std::string& rule) { _env.warn("link: dropped a message from the peer: " + rule); }

  Env& _env;
  Scheduler _scheduler;
  const uint32_t _ownParity;
  std::map<uint32_t, std::shared_ptr<Stream>> _channels;
  std::map<std::string, std::shared_ptr<Stream>> _unaccepted;
  std::deque<Opened> _waiters;
  uint64_t _nextOwn;
  const bool _holdStops;
  uint64_t _highestPeer = 0;
  size_t _ownOpen = 0;
  size_t _peerOpen = 0;
  uint64_t _nextDeadlineOrder = 0;
  bool _closed = false;
};

} // namespace nitrodebugger::wire

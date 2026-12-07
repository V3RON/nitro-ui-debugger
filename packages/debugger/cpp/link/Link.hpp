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

inline constexpr size_t kOpenLimit = 64;

class Link : public std::enable_shared_from_this<Link> {
public:
  struct Options {
    bool dialing = true;
    bool pingCarriesPayload = true;
    bool holdStopUntilNamed = false;
  };
  using Opened = std::function<void(std::shared_ptr<Stream>)>;

  static std::shared_ptr<Link> create(Env& env, Options options) {
    return std::shared_ptr<Link>(new Link(env, options));
  }

  void text(std::string text) { _scheduler.text(std::move(text)); }
  void binary(std::vector<uint8_t> bytes) { _scheduler.binary(std::move(bytes)); }
  void receive(const uint8_t* bytes, size_t length);
  void pong(const std::optional<std::string>& payload);
  void heartbeat() { _scheduler.ping(); }

  std::shared_ptr<Stream> tryOpen();
  void open(Opened opened);
  std::shared_ptr<Stream> accept(const std::string& id);

  bool holdsStops() const { return _holdStops; }
  bool awaitsNames() const;
  void named(const std::vector<std::string>& ids);

  void close();

  void pump() { _scheduler.pump(); }
  std::vector<Outbound> takeOutbox() { return _scheduler.takeOutbox(); }
  size_t unsentBytes() const { return _scheduler.unsentBytes(); }
  size_t openChannels() const { return _channels.size(); }

  std::optional<Time> nextDeadline() const;
  void expire();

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

}

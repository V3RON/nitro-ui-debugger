#include "../core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "DeviceLink.hpp"

#include "../core/Json.hpp"

#include <algorithm>
#include <cstdio>
#include <exception>
#include <random>
#include <utility>

namespace nitrodebugger {
namespace {

constexpr auto kSilenceLimit = kHeartbeatInterval * kHeartbeatMaxMissedPongs;

std::string randomChannelId() {
  static const char* const digits = "0123456789abcdef";
  std::random_device random;
  std::string out;
  for (int i = 0; i < 4; i++) {
    uint32_t value = random();
    for (int j = 0; j < 8; j++) {
      out += digits[value & 0xf];
      value >>= 4;
    }
  }
  return out;
}

} // namespace

/** What the core writes its JSON to: the socket, behind the scheduler. */
class DeviceLink::Socket : public Transport {
public:
  Socket(std::weak_ptr<DeviceLink> owner, uint64_t connection, std::shared_ptr<Transport> raw)
      : _owner(std::move(owner)), _connection(connection), _raw(std::move(raw)) {}

  void sendText(std::string text) override {
    if (const auto owner = _owner.lock()) owner->sendText(_connection, std::move(text));
  }
  void sendBinary(std::vector<uint8_t> frame) override {
    if (const auto owner = _owner.lock()) owner->sendBinary(_connection, std::move(frame));
  }
  void close(uint16_t code, const std::string& reason) override { _raw->close(code, reason); }

private:
  const std::weak_ptr<DeviceLink> _owner;
  const uint64_t _connection;
  const std::shared_ptr<Transport> _raw;
};

/** A user's hold on one stream. */
class DeviceLink::Handle : public Channel {
public:
  Handle(std::weak_ptr<DeviceLink> owner, std::shared_ptr<wire::Stream> stream)
      : _owner(std::move(owner)), _stream(std::move(stream)) {}

  const std::string& id() const override { return _stream->id; }

  size_t credit() const override {
    const auto owner = _owner.lock();
    if (!owner) return 0;
    std::lock_guard lock(owner->_mutex);
    return _stream->credit();
  }
  void write(std::vector<uint8_t> bytes, Done done) override {
    with([&] { _stream->write(std::move(bytes), std::move(done)); });
  }
  void whenCredit(Done done) override {
    with([&] { _stream->whenCredit(std::move(done)); });
  }
  void end(Done done) override {
    with([&] { _stream->end(std::move(done)); });
  }
  void abort() override {
    with([&] { _stream->abort(); });
  }
  void read(ReadDone done) override {
    with([&] { _stream->read(std::move(done)); });
  }
  void stop() override {
    with([&] { _stream->stop(); });
  }

private:
  template <typename Function>
  void with(Function function) {
    const auto owner = _owner.lock();
    if (!owner) return;
    std::lock_guard lock(owner->_mutex);
    // After `shutdown` nothing runs callbacks any more: refuse the call, so none piles up. Its
    // arguments, callback included, are released by the caller, after the lock.
    if (owner->_thread == nullptr) return;
    function();
    owner->scheduleLocked();
  }

  const std::weak_ptr<DeviceLink> _owner;
  const std::shared_ptr<wire::Stream> _stream;
};

std::shared_ptr<DeviceLink> DeviceLink::create(RoutingThread& thread, Options options) {
  return std::shared_ptr<DeviceLink>(new DeviceLink(thread, std::move(options)));
}

DeviceLink::DeviceLink(RoutingThread& thread, Options options) : _thread(&thread), _log(std::move(options.log)) {
  if (!_log) {
    _log = [](const std::string& message) { std::fprintf(stderr, "[nitro-debugger] %s\n", message.c_str()); };
  }
  // All of these run inside a call into a link, so with the lock held.
  _env.now = [this] { return _thread != nullptr ? _thread->now() : wire::Time(); };
  _env.warn = [this](std::string message) {
    _callbacks.push_back([log = _log, message = std::move(message)] { log(message); });
  };
  _env.defer = [this](std::function<void()> callback) { _callbacks.push_back(std::move(callback)); };
  _env.generateId = options.generateId ? std::move(options.generateId) : randomChannelId;
}

wire::Link* DeviceLink::find(uint64_t connection) {
  const auto found = _connections.find(connection);
  return found == _connections.end() ? nullptr : found->second.link.get();
}

std::shared_ptr<Transport> DeviceLink::connected(uint64_t connection, std::shared_ptr<Transport> raw) {
  // SPEC-GAP: §5.4 does not order a STOP against the message that names its channel. Here it follows
  // that message, so a send-only channel is never over before the peer could accept it.
  const wire::Link::Options options{true, raw->pingCarriesPayload(), true};
  std::lock_guard lock(_mutex);
  _connections[connection] = Connection{raw, wire::Link::create(_env, options), _env.now(), std::nullopt};
  return std::make_shared<Socket>(weak_from_this(), connection, std::move(raw));
}

void DeviceLink::sendText(uint64_t connection, std::string text) {
  std::lock_guard lock(_mutex);
  if (wire::Link* link = find(connection)) {
    std::vector<std::string> named;
    if (link->awaitsNames()) {
      if (auto message = json::parseMessage(text)) named = std::move(message->channels);
    }
    link->text(std::move(text));
    link->named(named);
    scheduleLocked();
  }
}

void DeviceLink::sendBinary(uint64_t connection, std::vector<uint8_t> frame) {
  std::lock_guard lock(_mutex);
  if (wire::Link* link = find(connection)) {
    link->binary(std::move(frame));
    scheduleLocked();
  }
}

void DeviceLink::binary(uint64_t connection, std::vector<uint8_t> frame) {
  std::lock_guard lock(_mutex);
  if (wire::Link* link = find(connection)) {
    link->receive(frame.data(), frame.size());
    scheduleLocked();
  }
}

void DeviceLink::pong(uint64_t connection, std::optional<std::string> payload) {
  std::lock_guard lock(_mutex);
  const auto found = _connections.find(connection);
  if (found == _connections.end()) return;
  found->second.unanswered.reset(); // any pong shows the socket is alive
  found->second.link->pong(payload);
  scheduleLocked();
}

void DeviceLink::disconnected(uint64_t connection) {
  Connection gone; // released after the lock: it may be the last hold on the socket
  std::lock_guard lock(_mutex);
  const auto found = _connections.find(connection);
  if (found == _connections.end()) return;
  found->second.link->close();
  gone = std::move(found->second);
  _connections.erase(found);
  scheduleLocked();
}

std::shared_ptr<Channel> DeviceLink::openChannel(uint64_t connection) {
  std::lock_guard lock(_mutex);
  wire::Link* link = find(connection);
  if (link == nullptr) return nullptr;
  // SPEC-GAP: §5.5 has a 65th openChannel wait. A reply names its channel when it is made, and
  // OPEN must go out before it, so here there is no channel instead: the caller fails the request.
  auto stream = link->tryOpen();
  scheduleLocked();
  if (!stream) return nullptr;
  return std::make_shared<Handle>(weak_from_this(), std::move(stream));
}

std::shared_ptr<Channel> DeviceLink::acceptChannel(uint64_t connection, const std::string& id) {
  std::lock_guard lock(_mutex);
  wire::Link* link = find(connection);
  if (link == nullptr) return nullptr;
  auto stream = link->accept(id);
  if (!stream) return nullptr;
  return std::make_shared<Handle>(weak_from_this(), std::move(stream));
}

size_t DeviceLink::unsentBytes(uint64_t connection) {
  std::lock_guard lock(_mutex);
  const wire::Link* link = find(connection);
  return link != nullptr ? link->unsentBytes() : 0;
}

void DeviceLink::shutdown() {
  // Released after the lock, with whatever the callbacks hold.
  std::map<uint64_t, Connection> connections;
  std::vector<std::function<void()>> callbacks;
  std::lock_guard lock(_mutex);
  _thread = nullptr;
  for (const auto& [id, connection] : _connections) connection.link->close();
  connections.swap(_connections);
  callbacks.swap(_callbacks);
}

void DeviceLink::scheduleLocked() {
  if (_flushPosted || _thread == nullptr) return;
  _flushPosted = true;
  _thread->post([weak = weak_from_this()] {
    if (const auto self = weak.lock()) self->flush();
  });
}

void DeviceLink::flush() {
  std::vector<std::pair<std::shared_ptr<Transport>, std::vector<wire::Outbound>>> sends;
  std::vector<std::function<void()>> callbacks;
  std::function<void(const std::string&)> log;
  {
    std::lock_guard lock(_mutex);
    _flushPosted = false;
    for (auto& [id, connection] : _connections) {
      connection.link->pump();
      auto outbox = connection.link->takeOutbox();
      const bool pings = std::any_of(outbox.begin(), outbox.end(),
                                     [](const auto& message) { return message.kind == wire::Outbound::Kind::Ping; });
      // Every acknowledgement ping counts for the heartbeat too.
      if (pings) {
        connection.pinged = _env.now();
        if (!connection.unanswered) connection.unanswered = connection.pinged;
      }
      if (!outbox.empty()) sends.emplace_back(connection.raw, std::move(outbox));
    }
    callbacks.swap(_callbacks);
    log = _log;
    armLocked();
  }
  for (auto& [raw, outbox] : sends) {
    for (auto& message : outbox) {
      switch (message.kind) {
        case wire::Outbound::Kind::Text: raw->sendText(std::move(message.text)); break;
        case wire::Outbound::Kind::Binary: raw->sendBinary(std::move(message.bytes)); break;
        case wire::Outbound::Kind::Ping:
          raw->sendPing(message.text);
          if (raw->lacksPing()) reportNoPing(raw);
          break;
      }
    }
  }
  for (const auto& callback : callbacks) {
    try {
      callback();
    } catch (const std::exception& error) {
      log(std::string("a channel callback threw: ") + error.what());
    } catch (...) {
      log("a channel callback threw");
    }
  }
}

void DeviceLink::reportNoPing(const std::shared_ptr<Transport>& raw) {
  std::function<void(const std::string&)> log;
  {
    std::lock_guard lock(_mutex);
    for (auto& [id, connection] : _connections) {
      if (connection.raw != raw || std::exchange(connection.reportedNoPing, true)) continue;
      log = _log;
    }
  }
  if (log) {
    log("error: this socket's Transport does not implement sendPing, so nothing sent on it is ever acknowledged "
        "and bulk data will stop after 256 KiB. Implement sendPing and report pongs with Core::transportPong.");
  }
}

bool DeviceLink::beatLocked(Connection& connection) {
  // A socket that cannot ping cannot be judged by its pongs; `reportNoPing` says so.
  if (connection.dead || connection.raw->lacksPing()) return false;
  const wire::Time now = _env.now();
  if (connection.unanswered && now >= *connection.unanswered + kSilenceLimit) {
    connection.dead = true;
    return true;
  }
  // One ping at a time: while one is unanswered, only the silence limit above runs.
  if (!connection.unanswered && now >= connection.pinged + kHeartbeatInterval) {
    connection.pinged = now;
    connection.link->heartbeat();
  }
  return false;
}

void DeviceLink::armLocked() {
  if (_thread == nullptr) return;
  std::optional<wire::Time> next;
  const auto consider = [&next](std::optional<wire::Time> deadline) {
    if (deadline && (!next || *deadline < *next)) next = deadline;
  };
  for (const auto& [id, connection] : _connections) {
    consider(connection.link->nextDeadline());
    if (connection.dead || connection.raw->lacksPing()) continue;
    // Never both: an overdue ping that `beatLocked` will not send would wake it again and again.
    if (connection.unanswered) {
      consider(*connection.unanswered + kSilenceLimit);
    } else {
      consider(connection.pinged + kHeartbeatInterval);
    }
  }
  if (!next || (_armed && *_armed <= *next)) return;
  _armed = next;
  const auto delay = std::chrono::ceil<std::chrono::milliseconds>(*next - _thread->now());
  _thread->postAfter(delay, [weak = weak_from_this(), at = *next] {
    if (const auto self = weak.lock()) self->tick(at);
  });
}

void DeviceLink::tick(wire::Time at) {
  std::vector<std::shared_ptr<Transport>> silent;
  {
    std::lock_guard lock(_mutex);
    // A later wake-up that an earlier one replaced finds nothing due and changes nothing.
    if (_armed == at) _armed.reset();
    for (auto& [id, connection] : _connections) {
      connection.link->expire();
      if (_thread != nullptr && beatLocked(connection)) silent.push_back(connection.raw);
    }
    scheduleLocked();
  }
  // Without the lock: `close` may call back into the Core. The platform logs the close and reconnects.
  const auto seconds = std::chrono::duration_cast<std::chrono::seconds>(kSilenceLimit).count();
  for (const auto& raw : silent) {
    raw->close(kCloseHeartbeatTimeout, "no pong from the hub in " + std::to_string(seconds) + " s");
  }
}

std::shared_ptr<DeviceLink> installDeviceLink(Core& core, DeviceLink::Options options) {
  if (!options.log) {
    options.log = [&core](const std::string& message) { core.log(message); };
  }
  auto link = DeviceLink::create(core.routingThread(), std::move(options));
  core.setLinkLayer(link);
  return link;
}

} // namespace nitrodebugger

#endif

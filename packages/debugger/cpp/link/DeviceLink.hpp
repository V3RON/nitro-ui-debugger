// The device's link (SPEC §5.4, §6.5): the LinkLayer of the core, one wire::Link
// per socket, keyed by the core's connection id.
//
// A platform installs it once, before its first socket opens:
//
//   installDeviceLink(Core::shared());
//
// Its raw Transport must then implement `sendPing`, and report pongs with
// `Core::transportPong`.
//
// Threads: channel methods and `sendText` come from any thread and only change
// state under the lock. Everything is written to the socket from the core's
// routing thread, so frames keep their order and no lock is held while writing.
// This class never calls into the Core while holding its lock.
//
// Heartbeat (SPEC §5.1, §6.2): a socket here is pinged every
// `kHeartbeatInterval`, one ping at a time: none goes out while another is
// unanswered. A socket that gets no pong for `kHeartbeatMaxMissedPongs`
// intervals after a ping is closed with `kCloseHeartbeatTimeout`, and its
// platform reports the close and reconnects as for any other.
#pragma once

#include "../core/Core.hpp"
#include "Link.hpp"

#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger {

class DeviceLink : public LinkLayer, public std::enable_shared_from_this<DeviceLink> {
public:
  struct Options {
    std::function<void(const std::string&)> log;
    /** Random by default. Tests pass their own. */
    std::function<std::string()> generateId;
  };

  /** `thread` must live until `shutdown`, which the Core calls when it goes. */
  static std::shared_ptr<DeviceLink> create(RoutingThread& thread, Options options);

  std::shared_ptr<Transport> connected(uint64_t connection, std::shared_ptr<Transport> raw) override;
  void binary(uint64_t connection, std::vector<uint8_t> frame) override;
  void disconnected(uint64_t connection) override;
  void pong(uint64_t connection, std::optional<std::string> payload) override;
  std::shared_ptr<Channel> openChannel(uint64_t connection) override;
  std::shared_ptr<Channel> acceptChannel(uint64_t connection, const std::string& id) override;
  void shutdown() override;

  /** Bytes sent on `connection` that the hub has not acknowledged. */
  size_t unsentBytes(uint64_t connection);

private:
  class Socket;
  class Handle;

  struct Connection {
    std::shared_ptr<Transport> raw;
    std::shared_ptr<wire::Link> link;
    /** When the last ping was handed to the socket; when it opened, before the first. */
    wire::Time pinged;
    /** When the first ping after the last pong was handed over. Empty if none was since. */
    std::optional<wire::Time> unanswered;
    bool reportedNoPing = false;
    /** Closed by the heartbeat; the platform has yet to say so. */
    bool dead = false;
  };

  DeviceLink(RoutingThread& thread, Options options);

  wire::Link* find(uint64_t connection);
  void sendText(uint64_t connection, std::string text);
  void sendBinary(uint64_t connection, std::vector<uint8_t> frame);
  /** Posts a flush, unless one is already on its way. Called with the lock held. */
  void scheduleLocked();
  /** Writes what may go and runs the callbacks. Routing thread. */
  void flush();
  /** Logs, once per connection, that its socket cannot ping. Routing thread. */
  void reportNoPing(const std::shared_ptr<Transport>& raw);
  /** Pings `connection` if it is due, and returns true if it has stopped answering. Called with the lock held. */
  bool beatLocked(Connection& connection);
  /** Keeps one wake-up posted for the earliest accept, stall or heartbeat timer. */
  void armLocked();
  void tick(wire::Time at);

  std::mutex _mutex;
  // Everything below is guarded by `_mutex`.
  RoutingThread* _thread;
  std::function<void(const std::string&)> _log;
  wire::Env _env;
  std::map<uint64_t, Connection> _connections;
  std::vector<std::function<void()>> _callbacks;
  bool _flushPosted = false;
  std::optional<wire::Time> _armed;
};

/** Creates the link of `core` and sets it as its LinkLayer. Before the first socket opens. */
std::shared_ptr<DeviceLink> installDeviceLink(Core& core, DeviceLink::Options options = {});

} // namespace nitrodebugger

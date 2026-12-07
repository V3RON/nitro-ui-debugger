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
    std::function<std::string()> generateId;
  };

  static std::shared_ptr<DeviceLink> create(RoutingThread& thread, Options options);

  std::shared_ptr<Transport> connected(uint64_t connection, std::shared_ptr<Transport> raw) override;
  void binary(uint64_t connection, std::vector<uint8_t> frame) override;
  void disconnected(uint64_t connection) override;
  void pong(uint64_t connection, std::optional<std::string> payload) override;
  std::shared_ptr<Channel> openChannel(uint64_t connection) override;
  std::shared_ptr<Channel> acceptChannel(uint64_t connection, const std::string& id) override;
  void shutdown() override;

  size_t unsentBytes(uint64_t connection);

private:
  class Socket;
  class Handle;

  struct Connection {
    std::shared_ptr<Transport> raw;
    std::shared_ptr<wire::Link> link;
    wire::Time pinged;
    std::optional<wire::Time> unanswered;
    bool reportedNoPing = false;
    bool dead = false;
  };

  DeviceLink(RoutingThread& thread, Options options);

  wire::Link* find(uint64_t connection);
  void sendText(uint64_t connection, std::string text);
  void sendBinary(uint64_t connection, std::vector<uint8_t> frame);
  void scheduleLocked();
  void flush();
  void reportNoPing(const std::shared_ptr<Transport>& raw);
  bool beatLocked(Connection& connection);
  void armLocked();
  void tick(wire::Time at);

  std::mutex _mutex;
  RoutingThread* _thread;
  std::function<void(const std::string&)> _log;
  wire::Env _env;
  std::map<uint64_t, Connection> _connections;
  std::vector<std::function<void()>> _callbacks;
  bool _flushPosted = false;
  std::optional<wire::Time> _armed;
};

std::shared_ptr<DeviceLink> installDeviceLink(Core& core, DeviceLink::Options options = {});

}

#pragma once

#include "Channel.hpp"

#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger {

class Transport {
public:
  virtual ~Transport() = default;
  virtual void sendText(std::string text) = 0;
  virtual void sendBinary(std::vector<uint8_t> frame) = 0;
  virtual void close(uint16_t code, const std::string& reason) = 0;

  virtual void sendPing(const std::string&) { _lacksPing = true; }
  bool lacksPing() const { return _lacksPing; }
  virtual bool pingCarriesPayload() const { return true; }

private:
  std::atomic<bool> _lacksPing{false};
};

class LinkLayer {
public:
  virtual ~LinkLayer() = default;
  virtual std::shared_ptr<Transport> connected(uint64_t connection, std::shared_ptr<Transport> raw) = 0;
  virtual void binary(uint64_t connection, std::vector<uint8_t> frame) = 0;
  virtual void disconnected(uint64_t connection) = 0;
  virtual void pong(uint64_t, std::optional<std::string>) {}
  virtual std::shared_ptr<Channel> openChannel(uint64_t) { return nullptr; }
  virtual std::shared_ptr<Channel> acceptChannel(uint64_t, const std::string&) {
    return nullptr;
  }
  virtual void shutdown() {}
};

}

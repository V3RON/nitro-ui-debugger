#include "host_device.h"

#include "core/Core.hpp"
#include "link/DeviceLink.hpp"

#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

using namespace nitrodebugger;

namespace {

constexpr char kDigits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string encode(const std::vector<uint8_t>& bytes) {
  std::string out;
  uint32_t bits = 0;
  int count = 0;
  for (const uint8_t byte : bytes) {
    bits = (bits << 8) | byte;
    count += 8;
    while (count >= 6) out += kDigits[(bits >> (count -= 6)) & 63];
  }
  if (count > 0) out += kDigits[(bits << (6 - count)) & 63];
  while (out.size() % 4 != 0) out += '=';
  return out;
}

std::vector<uint8_t> decode(const std::string& text) {
  std::vector<uint8_t> out;
  uint32_t bits = 0;
  int count = 0;
  for (const char c : text) {
    if (c == '=') break;
    const int value = static_cast<int>(std::string(kDigits).find(c));
    bits = (bits << 6) | static_cast<uint32_t>(value);
    count += 6;
    if (count >= 8) out.push_back(static_cast<uint8_t>(bits >> (count -= 8)));
  }
  return out;
}

class Lines : public Transport, public std::enable_shared_from_this<Lines> {
public:
  void sendText(std::string text) override { write("T " + text); }
  void sendBinary(std::vector<uint8_t> frame) override { write("B " + encode(frame)); }
  void close(uint16_t, const std::string&) override {}
  // A pipe has no ping. Answered from the routing thread, as a transport may not call back inline.
  void sendPing(const std::string& payload) override {
    Core::shared().routingThread().post([connection = _connection, payload] {
      Core::shared().transportPong(connection, payload);
    });
  }
  void setConnection(uint64_t connection) { _connection = connection; }

private:
  void write(const std::string& line) {
    const std::lock_guard lock(_mutex);
    std::cout << line << std::endl;
  }

  std::mutex _mutex;
  uint64_t _connection = 1; // the core's first
};

} // namespace

void host_device_run(void) {
  Core& core = Core::shared();
  Identity identity;
  identity.platform = "ios";
  identity.appId = "dev.example.host";
  identity.stableId = "host-device";
  identity.name = "Host";
  identity.model = "host";
  identity.osVersion = "1";
  identity.simulatorUdid = "HOST-DEVICE";
  identity.pid = 1;
  core.setIdentity(identity);
  installDeviceLink(core);
  const auto transport = std::make_shared<Lines>();
  const uint64_t connection = core.transportOpened(transport, "ws://127.0.0.1/device");
  transport->setConnection(connection);
  for (std::string line; std::getline(std::cin, line);) {
    if (line.rfind("T ", 0) == 0) core.transportText(connection, line.substr(2));
    else if (line.rfind("B ", 0) == 0) core.transportBinary(connection, decode(line.substr(2)));
  }
  core.transportClosed(connection);
  core.routingThread().waitIdle();
  std::_Exit(0); // the core and the sample's threads live as long as the process
}

#if defined(ND_JNI_HOST_TEST)
#include <jni.h>

extern "C" JNIEXPORT void JNICALL Java_HostMain_run(JNIEnv*, jclass) {
  host_device_run();
}
#endif

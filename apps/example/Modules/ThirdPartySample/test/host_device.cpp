// A "device" for test/check.test.ts: the real core and the real binding, with the socket's text
// frames on stdin and stdout, one per line.
#include "SampleBinding.hpp"
#include "core/Core.hpp"

#include <cstdlib>
#include <iostream>
#include <mutex>
#include <string>

using namespace nitrodebugger;

namespace {

class Lines : public Transport {
public:
  void sendText(std::string text) override {
    std::lock_guard lock(_mutex);
    std::cout << text << std::endl;
  }
  void sendBinary(std::vector<uint8_t>) override {}
  void close(uint16_t, const std::string&) override {}

private:
  std::mutex _mutex;
};

} // namespace

int main() {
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
  third_party_sample_bind();
  const uint64_t connection = core.transportOpened(std::make_shared<Lines>(), "ws://127.0.0.1/device");
  for (std::string line; std::getline(std::cin, line);) core.transportText(connection, line);
  core.transportClosed(connection);
  core.routingThread().waitIdle();
  std::_Exit(0); // the core and the sample's thread live as long as the process
}

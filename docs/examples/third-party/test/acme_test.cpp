// AcmeStorageDebugging against the real core, with a fake socket to the hub.
#include "AcmeStorageDebugging.hpp"
#include "core/CApi.hpp"
#include "support.hpp"

#include <atomic>
#include <stdexcept>

using test::Harness;

namespace {

/** The next message the device sends, waiting for the module's own thread. */
std::string next(Harness& h) {
  std::vector<std::string> messages;
  test::await([&] {
    for (auto& message : h.sent()) messages.push_back(std::move(message));
    return !messages.empty();
  });
  CHECK(messages.size() == 1);
  return messages[0];
}

} // namespace

TEST(serves_keys_off_the_routing_thread_and_cleans_up) {
  static Harness* const h = new Harness();
  nitrodebugger::setCApiCore(&h->core);

  static std::atomic<bool> onRoutingThread{false};
  static std::atomic<bool> fail{false};
  auto debugging = acmestorage::Debugging::start(nitro_debug_api_v1(), [] {
    if (h->core.routingThread().isCurrent()) onRoutingThread = true;
    if (fail) throw std::runtime_error("the store is closed");
    return std::string(R"(["theme","token"])");
  });
  CHECK(debugging != nullptr);
  // The name is taken now.
  CHECK(acmestorage::Debugging::start(nitro_debug_api_v1(), [] { return std::string("[]"); }) == nullptr);
  CHECK(acmestorage::Debugging::start(nullptr, [] { return std::string("[]"); }) == nullptr);

  h->open();
  CHECK(test::contains(h->only(), R"("domains":[{"name":"AcmeStorage","version":1}])"));

  h->receive(R"({"id":1,"method":"AcmeStorage.keys"})");
  CHECK_EQ(next(*h), R"({"id":1,"result":{"keys":["theme","token"]}})");

  h->receive(R"({"id":2,"method":"AcmeStorage.nothing"})");
  CHECK_EQ(test::errorOf(next(*h)), "MethodNotFound");

  fail = true;
  h->receive(R"({"id":3,"method":"AcmeStorage.keys"})");
  CHECK_EQ(test::errorOf(next(*h)), "Internal");
  fail = false;

  // No events until a tool enables the domain. The reply after it shows the module's thread is past the
  // refresh, so nothing is left to send once the domain is enabled.
  h->receive(R"({"method":"AcmeStorage.refresh"})");
  h->receive(R"({"id":30,"method":"AcmeStorage.keys"})");
  CHECK_EQ(next(*h), R"({"id":30,"result":{"keys":["theme","token"]}})");
  h->receive(R"({"id":4,"method":"AcmeStorage.enable"})");
  CHECK_EQ(next(*h), R"({"id":4,"result":{}})");
  h->receive(R"({"method":"AcmeStorage.refresh"})");
  CHECK_EQ(next(*h), R"({"method":"AcmeStorage.changed","params":{"keys":["theme","token"]}})");

  debugging.reset();
  CHECK_EQ(next(*h), R"({"method":"Device.domainRemoved","params":{"name":"AcmeStorage"}})");
  h->receive(R"({"id":5,"method":"AcmeStorage.keys"})");
  CHECK_EQ(test::errorOf(next(*h)), "TargetUnavailable");
  CHECK(!onRoutingThread);
}

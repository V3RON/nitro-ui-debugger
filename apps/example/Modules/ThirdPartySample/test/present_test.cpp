// The binding in a process that has the debugger: the real core, found through dlsym, with a fake
// socket to the hub. The sample's own timer runs in real time, the core's clock is the harness's.
#include "SampleBinding.hpp"
#include "core/CApi.hpp"
#include "support.hpp"

using namespace std::chrono_literals;
using test::Harness;
using test::Results;

namespace {

/** One for the whole run and never destroyed: the sample keeps its registration for the process. */
Harness& harness() {
  static Harness* const instance = [] {
    auto* created = new Harness();
    nitrodebugger::setCApiCore(&created->core);
    third_party_sample_bind();
    return created;
  }();
  return *instance;
}

/** The first `count` messages sent from here on, waiting for the sample's thread. */
std::vector<std::string> next(size_t count) {
  std::vector<std::string> messages;
  test::await([&] {
    for (auto& message : harness().sent()) messages.push_back(std::move(message));
    return messages.size() >= count;
  });
  return messages;
}

std::vector<std::string> sentDuring(std::chrono::milliseconds time) {
  std::this_thread::sleep_for(time);
  return harness().sent();
}

std::string tick(int seq) {
  return R"({"method":"Sample.tick","params":{"seq":)" + std::to_string(seq) + "}}";
}

void request(int id, const std::string& method, const std::string& params = "") {
  harness().receive(R"({"id":)" + std::to_string(id) + R"(,"method":")" + method + '"' +
                    (params.empty() ? "" : R"(,"params":)" + params) + "}");
}

/** The id of the `Hub.time` call the device just sent. */
std::string hubCall() {
  const auto message = nitrodebugger::json::parseMessage(harness().only());
  CHECK(message && message->rawId && message->method);
  CHECK_EQ(*message->method, "Hub.time");
  return *message->rawId;
}

} // namespace

TEST(registers_before_any_socket_and_only_once) {
  Harness& h = harness();
  third_party_sample_bind();
  CHECK(thirdpartysample::findDebuggerApi() == nitro_debug_api_v1());
  h.open();
  const std::string hello = h.only();
  CHECK(test::contains(hello, R"("method":"Device.hello")"));
  CHECK(test::contains(hello, R"("domains":[{"name":"Sample","version":1}])"));
}

TEST(ping_answers_at_once_with_the_params) {
  request(1, "Sample.ping", R"({"a":[1,null,"quote \" żółć"]})");
  CHECK_EQ(harness().only(), R"({"id":1,"result":{"pong":true,"echo":{"a":[1,null,"quote \" żółć"]}}})");
  request(2, "Sample.ping");
  CHECK_EQ(harness().only(), R"({"id":2,"result":{"pong":true,"echo":null}})");
}

TEST(later_answers_once_from_another_thread_without_blocking_others) {
  request(3, "Sample.later", R"({"n":3})");
  CHECK_EQ(harness().sent().size(), 0u);
  request(4, "Sample.ping");
  CHECK_EQ(harness().only(), R"({"id":4,"result":{"pong":true,"echo":null}})");
  CHECK_EQ(next(1), std::vector<std::string>{R"({"id":3,"result":{"later":true,"echo":{"n":3}}})"});
  CHECK_EQ(sentDuring(500ms).size(), 0u);
}

TEST(hubTime_passes_on_what_the_hub_says) {
  Harness& h = harness();
  request(5, "Sample.hubTime");
  h.receive(R"({"id":)" + hubCall() + R"(,"result":{"now":1234}})");
  CHECK_EQ(h.only(), R"({"id":5,"result":{"now":1234}})");

  request(6, "Sample.hubTime");
  h.receive(R"({"id":)" + hubCall() + R"(,"error":{"code":"TargetUnavailable","message":"no hub"}})");
  CHECK_EQ(h.only(), R"({"id":6,"error":{"code":"TargetUnavailable","message":"no hub"}})");

  request(7, "Sample.hubTime");
  hubCall();
  h.advance(10s);
  CHECK_EQ(test::errorOf(h.only()), "Timeout");
}

TEST(an_unknown_method_is_refused) {
  request(8, "Sample.nothing");
  CHECK_EQ(test::errorOf(harness().only()), "MethodNotFound");
}

TEST(ticks_only_while_enabled) {
  Harness& h = harness();
  CHECK_EQ(sentDuring(1300ms).size(), 0u);

  const auto started = std::chrono::steady_clock::now();
  request(10, "Sample.enable");
  CHECK_EQ(h.only(), R"({"id":10,"result":{}})");
  CHECK_EQ(next(2), (std::vector<std::string>{tick(1), tick(2)}));
  CHECK(std::chrono::steady_clock::now() - started >= 1900ms);

  request(11, "Sample.disable");
  CHECK_EQ(h.only(), R"({"id":11,"result":{}})");
  CHECK_EQ(sentDuring(2200ms).size(), 0u);

  // Switching quickly leaves one series of ticks, not several, and the count shows none were sent meanwhile.
  request(12, "Sample.enable");
  request(13, "Sample.disable");
  request(14, "Sample.enable");
  h.sent();
  const auto ticks = sentDuring(2500ms);
  CHECK_EQ(ticks, (std::vector<std::string>{tick(3), tick(4)}));
}

TEST(a_closed_socket_stops_the_ticks) {
  Harness& h = harness();
  h.disconnect();
  std::this_thread::sleep_for(2200ms);
  h.connect();
  CHECK_EQ(sentDuring(1300ms).size(), 0u);
  request(15, "Sample.enable");
  h.sent();
  CHECK_EQ(next(1), std::vector<std::string>{tick(5)});
  request(16, "Sample.disable");
  h.sent();
}

TEST(a_call_while_disconnected_fails_at_once) {
  Harness& h = harness();
  h.disconnect();
  Results results;
  h.core.call("Sample.hubTime", std::nullopt, results.completion());
  test::await([&] {
    h.settle();
    std::lock_guard lock(results.mutex);
    return !results.values.empty();
  });
  CHECK_EQ(results.one(), "TargetUnavailable: not connected");
}

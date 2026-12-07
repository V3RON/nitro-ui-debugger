// The contract of SPEC §8.1, through the exported C ABI, one bullet at a time.
#include "support.hpp"
#include "third_party.h"

#include "core/CApi.hpp"

#include <cstring>
#include <future>

using namespace test;
using namespace std::chrono_literals;

namespace {

struct Abi : Harness {
  const nd_api_v1* api;
  Abi() {
    setCApiCore(&core);
    api = nitro_debug_api_v1();
  }
  ~Abi() { setCApiCore(nullptr); }
};

/** Everything a callback saw. It copies, since the pointers die with the call. */
struct Seen {
  Core* core = nullptr;
  std::mutex mutex;
  std::vector<std::string> values;
  nd_reply_fn reply = nullptr;
  void* replyContext = nullptr;

  void add(const std::string& value) {
    CHECK(core->routingThread().isCurrent());
    std::lock_guard lock(mutex);
    values.push_back(value);
  }
  std::vector<std::string> take() {
    std::lock_guard lock(mutex);
    return std::exchange(values, {});
  }
};

void keepReply(void* user, const char* method, const char* params, nd_reply_fn reply, void* context) {
  auto* seen = static_cast<Seen*>(user);
  seen->add(std::string(method) + " " + params);
  seen->reply = reply;
  seen->replyContext = context;
}

void onEvent(void* user, const char* event, const char* params) {
  static_cast<Seen*>(user)->add(std::string(event) + " " + params);
}

void onResult(void* user, const char* result, const char* error) {
  CHECK((result == nullptr) != (error == nullptr));
  static_cast<Seen*>(user)->add(result != nullptr ? std::string("ok ") + result : std::string(error));
}

void onEnabled(void* user, int enabled) {
  static_cast<Seen*>(user)->add(enabled != 0 ? "1" : "0");
}

} // namespace

TEST(abi_versioning_by_size_and_symbol) {
  Abi h;
  CHECK_EQ(h.api->version, 1u);
  CHECK_EQ(h.api->size, sizeof(nd_api_v1));
  // How a module guards a field added after the first release of v1.
  CHECK(h.api->size >= offsetof(nd_api_v1, set_enabled_listener) + sizeof(h.api->set_enabled_listener));
  CHECK(h.api->register_domain && h.api->emit && h.api->subscribe && h.api->call && h.api->unregister_domain &&
        h.api->unsubscribe && h.api->is_enabled && h.api->set_enabled_listener);
  CHECK(third_party_finds("nitro_debug_api_v1"));
  CHECK(!third_party_finds("nitro_debug_api_v999"));
  CHECK(!third_party_finds("nitro_debug_api_v2"));
}

TEST(abi_serves_a_c_module_that_bound_with_dlsym_before_the_socket_existed) {
  Abi h;
  const nd_api_v1* api = third_party_bind();
  CHECK(api == h.api);
  h.open();
  CHECK(contains(h.only(), "{\"name\":\"AcmeSample\",\"version\":1}"));
  h.receive("{\"id\":1,\"method\":\"AcmeSample.ping\"}");
  CHECK_EQ(h.only(), "{\"id\":1,\"result\":{\"pong\":true}}");
  h.receive("{\"id\":2,\"method\":\"AcmeSample.echo\",\"params\":[\"é\",\"🎉\"]}");
  CHECK_EQ(h.only(), "{\"id\":2,\"result\":[\"é\",\"🎉\"]}");
  h.receive("{\"id\":3,\"method\":\"AcmeSample.nope\"}");
  CHECK_EQ(h.only(), "{\"id\":3,\"error\":{\"code\":\"MethodNotFound\",\"message\":\"no such method\"}}");
}

TEST(abi_strings_are_copied_on_the_way_in_and_checked) {
  Abi h;
  h.connect();
  {
    // The caller may reuse its buffers as soon as the function returns.
    std::string domain = "Acme";
    std::string event = "saved";
    std::string params = "{\"s\":\"zażółć\"}";
    h.api->emit(domain.c_str(), event.c_str(), params.c_str());
    std::fill(params.begin(), params.end(), 'x');
  }
  CHECK_EQ(h.only(), "{\"method\":\"Acme.saved\",\"params\":{\"s\":\"zażółć\"}}");
  h.api->emit("Acme", "bare", nullptr);
  CHECK_EQ(h.only(), "{\"method\":\"Acme.bare\"}");

  Seen seen;
  seen.core = &h.core;
  h.api->emit("Acme", "broken", "{");
  h.api->emit("Acme", "latin1", "\"\xe9\"");
  h.api->call("Hub.time", "not json", onResult, &seen);
  h.settle();
  CHECK(h.sent().empty());
  const auto invalid = seen.take();
  CHECK_EQ(invalid.size(), 1u);
  CHECK(invalid[0].starts_with("InvalidParams: "));

  // NULL arguments do nothing.
  h.api->emit(nullptr, "x", nullptr);
  h.api->emit("Acme", nullptr, nullptr);
  h.api->call(nullptr, nullptr, nullptr, nullptr);
  CHECK_EQ(h.api->register_domain(nullptr, keepReply, &seen), -1);
  CHECK_EQ(h.api->register_domain("Acme", nullptr, &seen), -1);
  CHECK_EQ(h.api->subscribe(nullptr, onEvent, &seen), -1);
  CHECK_EQ(h.api->subscribe("Hub.broadcast", nullptr, &seen), -1);
  CHECK_EQ(h.api->unregister_domain(nullptr), -1);
  CHECK_EQ(h.api->is_enabled(nullptr), 0);
  h.api->set_enabled_listener(nullptr, onEnabled, &seen);
  CHECK(h.sent().empty());
}

TEST(abi_names_are_copied_by_registrations) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  std::string domain = "Acme";
  std::string event = "Hub.broadcast";
  std::string toggle = "AcmeToggle";
  CHECK_EQ(h.api->register_domain(domain.c_str(), keepReply, &seen), 0);
  CHECK(h.api->subscribe(event.c_str(), onEvent, &seen) > 0);
  h.api->set_enabled_listener(toggle.c_str(), onEnabled, &seen);
  for (std::string* buffer : {&domain, &event, &toggle}) std::fill(buffer->begin(), buffer->end(), 'x');

  h.open();
  CHECK(contains(h.only(), "\"domains\":[{\"name\":\"Acme\",\"version\":1}]"));
  h.receive("{\"id\":1,\"method\":\"Acme.x\"}");
  h.receive("{\"method\":\"Hub.broadcast\"}");
  h.receive("{\"id\":2,\"method\":\"AcmeToggle.enable\"}");
  CHECK_EQ(seen.take(), (std::vector<std::string>{"Acme.x null", "Hub.broadcast null", "1"}));
}

TEST(abi_a_local_call_copies_its_strings_before_it_is_served) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  third_party_bind();
  std::promise<void> release;
  auto released = release.get_future().share();
  h.core.routingThread().post([released] { released.wait(); });
  std::string method = "AcmeSample.echo";
  std::string params = "{\"s\":\"zażółć\"}";
  h.api->call(method.c_str(), params.c_str(), onResult, &seen);
  std::fill(method.begin(), method.end(), 'x');
  std::fill(params.begin(), params.end(), 'x');
  release.set_value();
  h.settle();
  CHECK_EQ(seen.take(), std::vector<std::string>{"ok {\"s\":\"zażółć\"}"});
}

TEST(abi_register_and_unregister_are_announced) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  h.connect();
  CHECK_EQ(h.api->register_domain("Acme", keepReply, &seen), 0);
  CHECK_EQ(h.only(), "{\"method\":\"Device.domainAdded\",\"params\":{\"name\":\"Acme\",\"version\":1}}");
  CHECK_EQ(h.api->unregister_domain("Acme"), 0);
  CHECK_EQ(h.only(), "{\"method\":\"Device.domainRemoved\",\"params\":{\"name\":\"Acme\"}}");
  CHECK_EQ(h.api->unregister_domain("Acme"), -1);
  CHECK(h.sent().empty());
}

TEST(abi_a_domain_enabled_before_it_registers_is_told_so) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Acme.enable\"}");
  CHECK_EQ(h.only(), "{\"id\":1,\"result\":{}}");
  CHECK_EQ(h.api->register_domain("Acme", keepReply, &seen), 0);
  CHECK_EQ(h.api->is_enabled("Acme"), 1);
  h.api->set_enabled_listener("Acme", onEnabled, &seen);
  h.settle();
  CHECK_EQ(seen.take(), std::vector<std::string>{"1"});
}

TEST(abi_malformed_names_are_refused_by_call_and_subscribe) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  h.connect();
  CHECK_EQ(h.api->subscribe("acme.x", onEvent, &seen), -1);
  h.api->call("acme.lower", nullptr, onResult, &seen);
  h.settle();
  const auto results = seen.take();
  CHECK_EQ(results.size(), 1u);
  CHECK(results[0].starts_with("MethodNotFound: "));
  CHECK(h.sent().empty());
}

TEST(abi_reply_works_later_from_any_thread_and_only_once) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  CHECK_EQ(h.api->register_domain("Acme", keepReply, &seen), 0);
  h.connect();

  h.receive("{\"id\":1,\"method\":\"Acme.work\",\"params\":{\"n\":1}}");
  CHECK_EQ(seen.take(), std::vector<std::string>{"Acme.work {\"n\":1}"});
  CHECK(h.sent().empty());
  std::thread([&] {
    std::string result = "{\"done\":true}";
    seen.reply(seen.replyContext, result.c_str(), nullptr);
    std::fill(result.begin(), result.end(), 'x');
  }).join();
  CHECK_EQ(h.only(), "{\"id\":1,\"result\":{\"done\":true}}");
  seen.reply(seen.replyContext, "2", nullptr); // a mistake of the module; ignored
  CHECK(h.sent().empty());

  const auto answer = [&](int id, const char* result, const char* error) {
    h.receive("{\"id\":" + std::to_string(id) + ",\"method\":\"Acme.work\"}");
    seen.reply(seen.replyContext, result, error);
    return h.only();
  };
  CHECK_EQ(answer(2, nullptr, nullptr), "{\"id\":2,\"result\":null}");
  CHECK_EQ(answer(3, nullptr, "disk full"), "{\"id\":3,\"error\":{\"code\":\"Internal\",\"message\":\"disk full\"}}");
  CHECK_EQ(answer(4, "1", "InvalidParams: need n"),
           "{\"id\":4,\"error\":{\"code\":\"InvalidParams\",\"message\":\"need n\"}}");
  CHECK_EQ(errorOf(answer(5, "{oops", nullptr)), "Internal");
  CHECK(json::isValid(answer(6, nullptr, "bad \xff bytes")));
}

TEST(abi_replies_from_many_threads_each_arrive_once) {
  Abi h;
  struct Pending {
    std::mutex mutex;
    std::vector<std::pair<nd_reply_fn, void*>> all;
  } pending;
  CHECK_EQ(h.api->register_domain(
               "Acme",
               [](void* user, const char*, const char*, nd_reply_fn reply, void* context) {
                 auto* waiting = static_cast<Pending*>(user);
                 std::lock_guard lock(waiting->mutex);
                 waiting->all.emplace_back(reply, context);
               },
               &pending),
           0);
  h.connect();
  for (int id = 1; id <= 64; id++) h.core.transportText(h.connection, "{\"id\":" + std::to_string(id) + ",\"method\":\"Acme.x\"}");
  h.settle();
  std::vector<std::thread> threads;
  for (int t = 0; t < 4; t++) {
    threads.emplace_back([&] {
      // Every thread answers every request: three of the four answers are duplicates.
      for (const auto& [reply, context] : pending.all) reply(context, "1", nullptr);
    });
  }
  for (auto& thread : threads) thread.join();
  CHECK_EQ(h.sent().size(), 64u);
}

TEST(abi_callbacks_run_on_the_routing_thread) {
  Abi h;
  Seen seen;
  seen.core = &h.core; // `add` checks the thread of every callback
  CHECK(!h.core.routingThread().isCurrent());
  CHECK_EQ(h.api->register_domain("Acme", keepReply, &seen), 0);
  CHECK(h.api->subscribe("Hub.broadcast", onEvent, &seen) > 0);
  h.api->set_enabled_listener("Acme", onEnabled, &seen);
  h.connect();
  h.receive("{\"method\":\"Hub.broadcast\"}");
  h.receive("{\"id\":1,\"method\":\"Acme.enable\"}");
  h.api->call("Acme.local", nullptr, onResult, &seen); // from this thread
  h.settle();
  std::thread([&] { seen.reply(seen.replyContext, "7", nullptr); }).join();
  h.settle();
  h.disconnect(); // enabled listener again, though a platform thread closed the socket
  h.api->call("Hub.time", nullptr, onResult, &seen);
  h.settle();
  CHECK_EQ(seen.take(), (std::vector<std::string>{"Hub.broadcast null", "1", "Acme.local null", "ok 7", "0",
                                                "TargetUnavailable: not connected"}));
}

TEST(abi_a_call_made_inside_a_handler_does_not_reenter) {
  Abi h;
  struct State {
    const nd_api_v1* api;
    std::vector<std::string> order;
  } state{h.api, {}};
  CHECK_EQ(h.api->register_domain(
               "AcmeA",
               [](void* user, const char*, const char*, nd_reply_fn reply, void* context) {
                 auto* s = static_cast<State*>(user);
                 s->order.push_back("A in");
                 s->api->call("AcmeB.x", "{}", [](void* u, const char* result, const char*) {
                   static_cast<State*>(u)->order.push_back(std::string("A got ") + result);
                 }, s);
                 s->order.push_back("A out");
                 reply(context, nullptr, nullptr);
               },
               &state),
           0);
  CHECK_EQ(h.api->register_domain(
               "AcmeB",
               [](void* user, const char*, const char* params, nd_reply_fn reply, void* context) {
                 static_cast<State*>(user)->order.push_back("B");
                 reply(context, params, nullptr);
               },
               &state),
           0);
  h.api->call("AcmeA.x", nullptr, nullptr, nullptr);
  h.settle();
  CHECK_EQ(state.order, (std::vector<std::string>{"A in", "A out", "B", "A got {}"}));
}

TEST(abi_register_and_unregister) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  CHECK_EQ(h.api->register_domain("Acme", keepReply, &seen), 0);
  CHECK_EQ(h.api->register_domain("Acme", keepReply, &seen), -1);
  for (const char* name : {"Device", "Target", "Hub", "Log", "Network", "ViewTree", "Screenshot", "acme", ""}) {
    CHECK_EQ(h.api->register_domain(name, keepReply, &seen), -1);
  }
  // A module cannot remove a domain it could not have registered.
  CHECK(h.core.registerDomain("Log", 1, echo()));
  CHECK_EQ(h.api->unregister_domain("Log"), -1);
  const int runtime = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(runtime, "AppState", 1, echo()));
  CHECK_EQ(h.api->unregister_domain("AppState"), -1);
  CHECK_EQ(h.api->unregister_domain("Acme"), 0);
  CHECK_EQ(h.api->unregister_domain("Acme"), -1);
  h.api->call("Acme.x", nullptr, onResult, &seen);
  h.settle();
  CHECK_EQ(seen.take(), std::vector<std::string>{"TargetUnavailable: not connected"});
}

TEST(abi_subscribe_and_unsubscribe) {
  Abi h;
  Seen first;
  Seen second;
  first.core = second.core = &h.core;
  const int a = h.api->subscribe("Hub.broadcast", onEvent, &first);
  const int b = h.api->subscribe("Hub.broadcast", onEvent, &second);
  CHECK(a > 0 && b > a);
  h.connect();
  h.receive("{\"method\":\"Hub.broadcast\",\"params\":1}");
  CHECK_EQ(h.api->unsubscribe(a), 0);
  CHECK_EQ(h.api->unsubscribe(a), -1);
  CHECK_EQ(h.api->unsubscribe(12345), -1);
  h.receive("{\"method\":\"Hub.broadcast\",\"params\":2}");
  CHECK_EQ(first.take(), std::vector<std::string>{"Hub.broadcast 1"});
  CHECK_EQ(second.take(), (std::vector<std::string>{"Hub.broadcast 1", "Hub.broadcast 2"}));
}

TEST(abi_enabled_listener_and_is_enabled) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  CHECK_EQ(h.api->register_domain("Acme", keepReply, &seen), 0);
  h.api->set_enabled_listener("Acme", onEnabled, &seen);
  h.connect();
  CHECK_EQ(h.api->is_enabled("Acme"), 0);
  h.receive("{\"id\":1,\"method\":\"Acme.enable\"}");
  h.receive("{\"id\":2,\"method\":\"Acme.enable\"}");
  CHECK_EQ(h.api->is_enabled("Acme"), 1);
  h.receive("{\"id\":3,\"method\":\"Acme.disable\"}");
  CHECK_EQ(h.api->is_enabled("Acme"), 0);
  CHECK_EQ(seen.take(), (std::vector<std::string>{"1", "0"}));
  h.api->set_enabled_listener("Acme", nullptr, nullptr);
  h.receive("{\"id\":4,\"method\":\"Acme.enable\"}");
  CHECK(seen.take().empty());
}

TEST(abi_user_is_not_touched_after_removal) {
  Abi h;
  auto* seen = new Seen();
  seen->core = &h.core;
  CHECK_EQ(h.api->register_domain("Acme", keepReply, seen), 0);
  const int subscription = h.api->subscribe("Hub.broadcast", onEvent, seen);
  h.api->set_enabled_listener("Acme", onEnabled, seen);
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Acme.enable\"}");
  // Work already queued for the routing thread must not reach the callbacks either.
  std::promise<void> release;
  auto released = release.get_future().share();
  h.core.routingThread().post([released] { released.wait(); });
  h.core.transportText(h.connection, "{\"method\":\"Hub.broadcast\"}");
  h.core.transportText(h.connection, "{\"id\":2,\"method\":\"Acme.x\"}");
  h.core.transportText(h.connection, "{\"id\":3,\"method\":\"Acme.disable\"}");
  CHECK_EQ(h.api->unsubscribe(subscription), 0);
  h.api->set_enabled_listener("Acme", nullptr, nullptr);
  CHECK_EQ(h.api->unregister_domain("Acme"), 0);
  delete seen; // AddressSanitizer reports any later use
  release.set_value();
  h.settle();
}

TEST(abi_removal_from_another_thread_waits_for_the_running_callback) {
  Abi h;
  struct Gate {
    std::atomic<bool> entered{false};
    std::atomic<bool> left{false};
    std::promise<void> release;
    std::shared_future<void> released = release.get_future().share();
    void pass() {
      entered = true;
      released.wait();
      left = true;
    }
  };

  const auto check = [&](Gate& gate, const std::function<void()>& trigger, const std::function<void()>& remove) {
    trigger();
    await([&] { return gate.entered.load(); });
    std::atomic<bool> returned{false};
    std::thread remover([&] {
      remove();
      CHECK(gate.left.load());
      returned = true;
    });
    std::this_thread::sleep_for(50ms); // give a core that does not wait the chance to return
    CHECK(!returned.load());
    gate.release.set_value();
    remover.join();
    h.settle();
  };

  h.connect();
  {
    Gate gate;
    CHECK_EQ(h.api->register_domain(
                 "Acme",
                 [](void* user, const char*, const char*, nd_reply_fn reply, void* context) {
                   static_cast<Gate*>(user)->pass();
                   reply(context, nullptr, nullptr);
                 },
                 &gate),
             0);
    check(gate, [&] { h.core.transportText(h.connection, "{\"id\":1,\"method\":\"Acme.x\"}"); },
          [&] { CHECK_EQ(h.api->unregister_domain("Acme"), 0); });
  }
  {
    Gate gate;
    const int subscription = h.api->subscribe(
        "Hub.broadcast", [](void* user, const char*, const char*) { static_cast<Gate*>(user)->pass(); }, &gate);
    check(gate, [&] { h.core.transportText(h.connection, "{\"method\":\"Hub.broadcast\"}"); },
          [&] { CHECK_EQ(h.api->unsubscribe(subscription), 0); });
  }
  {
    Gate gate;
    CHECK(h.core.registerDomain("AcmeToggle", 1, echo()));
    h.api->set_enabled_listener("AcmeToggle", [](void* user, int) { static_cast<Gate*>(user)->pass(); }, &gate);
    check(gate, [&] { h.core.transportText(h.connection, "{\"id\":2,\"method\":\"AcmeToggle.enable\"}"); },
          [&] { h.api->set_enabled_listener("AcmeToggle", nullptr, nullptr); });
  }
}

TEST(abi_callbacks_may_remove_themselves) {
  Abi h;
  struct Self {
    const nd_api_v1* api;
    int subscription = 0;
    int events = 0;
    int requests = 0;
  } self{h.api};
  self.subscription = h.api->subscribe(
      "Hub.broadcast",
      [](void* user, const char*, const char*) {
        auto* s = static_cast<Self*>(user);
        s->events++;
        CHECK_EQ(s->api->unsubscribe(s->subscription), 0);
      },
      &self);
  CHECK_EQ(h.api->register_domain(
               "Acme",
               [](void* user, const char*, const char*, nd_reply_fn reply, void* context) {
                 auto* s = static_cast<Self*>(user);
                 s->requests++;
                 CHECK_EQ(s->api->unregister_domain("Acme"), 0);
                 reply(context, nullptr, nullptr);
               },
               &self),
           0);
  h.connect();
  h.receive("{\"method\":\"Hub.broadcast\"}");
  h.receive("{\"method\":\"Hub.broadcast\"}");
  h.receive("{\"id\":1,\"method\":\"Acme.x\"}");
  h.receive("{\"id\":2,\"method\":\"Acme.x\"}");
  CHECK_EQ(self.events, 1);
  CHECK_EQ(self.requests, 1);
}

TEST(abi_delivery_while_disconnected) {
  Abi h;
  Seen seen;
  seen.core = &h.core;
  h.api->emit("Acme", "lost", "{}");
  h.api->call("Hub.time", nullptr, onResult, &seen);
  h.api->call("Hub.time", nullptr, nullptr, nullptr);
  h.settle(); // no clock movement: the error is immediate
  CHECK_EQ(seen.take(), std::vector<std::string>{"TargetUnavailable: not connected"});
  third_party_bind();
  h.api->call("AcmeSample.ping", nullptr, onResult, &seen);
  h.settle();
  CHECK_EQ(seen.take(), std::vector<std::string>{"ok {\"pong\":true}"});
  h.connect();
  CHECK(h.sent().empty());

  h.api->call("Hub.time", "{\"askedBy\":\"Acme\"}", onResult, &seen);
  CHECK_EQ(h.only(), "{\"id\":4,\"method\":\"Hub.time\",\"params\":{\"askedBy\":\"Acme\"}}");
  h.advance(10s);
  CHECK_EQ(seen.take(), std::vector<std::string>{"Timeout: Hub.time got no reply within 10 s"});
}

TEST(abi_may_be_used_from_many_threads_at_once) {
  Abi h;
  CHECK(h.core.registerDomain("Echo", 1, echo()));
  h.connect();
  std::atomic<int> results{0};
  std::vector<std::thread> threads;
  for (int t = 0; t < 4; t++) {
    threads.emplace_back([&, t] {
      const std::string name = "Acme" + std::to_string(t);
      const std::string event = "Hub.event" + std::to_string(t);
      for (int i = 0; i < 100; i++) {
        CHECK_EQ(h.api->register_domain(name.c_str(), [](void*, const char*, const char*, nd_reply_fn reply, void* context) {
          reply(context, "1", nullptr);
        }, nullptr), 0);
        const int subscription = h.api->subscribe(event.c_str(), [](void*, const char*, const char*) {}, nullptr);
        h.api->set_enabled_listener(name.c_str(), [](void*, int) {}, nullptr);
        h.api->emit(name.c_str(), "tick", "1");
        h.api->is_enabled(name.c_str());
        h.api->call("Echo.x", "1", [](void* user, const char*, const char*) {
          static_cast<std::atomic<int>*>(user)->fetch_add(1);
        }, &results);
        h.core.transportText(h.connection, "{\"method\":\"" + event + "\"}");
        h.core.transportText(h.connection, "{\"id\":1,\"method\":\"" + name + ".enable\"}");
        h.api->set_enabled_listener(name.c_str(), nullptr, nullptr);
        CHECK_EQ(h.api->unsubscribe(subscription), 0);
        CHECK_EQ(h.api->unregister_domain(name.c_str()), 0);
      }
    });
  }
  for (auto& thread : threads) thread.join();
  h.settle();
  CHECK_EQ(results.load(), 400);
}

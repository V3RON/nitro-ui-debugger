// JsSession on the core's host harness, with a fake JS thread and a fake blob sink.
#include "support.hpp"

#include "session/JsSession.hpp"

#include <deque>
#include <future>
#include <map>
#include <optional>

using namespace test;
using namespace std::chrono_literals;

namespace {

/** Stands for the runtime's dispatcher: tasks wait until the test runs or drops them. */
class FakeJsThread {
public:
  using Call = std::function<std::string(const std::string&, const std::string&)>;

  JsHandler handler(Call call) {
    return JsHandler{[this](std::function<void()> task) {
                       std::lock_guard lock(_mutex);
                       if (gone) return false;
                       _tasks.push_back(std::move(task));
                       return true;
                     },
                     std::move(call)};
  }

  size_t queued() {
    std::lock_guard lock(_mutex);
    return _tasks.size();
  }

  /** Runs what is queued on the calling thread, which plays the JS thread. */
  void run() {
    while (auto task = next()) task();
  }

  /** Destroys the queued tasks without running them, as a dying dispatcher does. */
  void drop() {
    while (next()) {
    }
  }

  std::atomic<bool> gone{false};

private:
  std::function<void()> next() {
    std::lock_guard lock(_mutex);
    if (_tasks.empty()) return {};
    auto task = std::move(_tasks.front());
    _tasks.pop_front();
    return task;
  }

  std::mutex _mutex;
  std::deque<std::function<void()>> _tasks;
};

struct FakeSink : BlobSink {
  std::vector<std::vector<uint8_t>> opened;
  size_t capacity = 1000;
  std::function<void()> onOpen;

  std::optional<std::string> open(std::vector<uint8_t> bytes) override {
    if (onOpen) onOpen();
    if (opened.size() >= capacity) return std::nullopt;
    opened.push_back(std::move(bytes));
    return "blob-" + std::to_string(opened.size());
  }
};

struct Fixture {
  Harness h;
  FakeJsThread js;
  std::shared_ptr<FakeSink> sink = std::make_shared<FakeSink>();
  std::unique_ptr<JsSession> session;

  Fixture() {
    h.connect();
    session = std::make_unique<JsSession>(h.core, sink);
    h.sent();
  }

  void serve(const std::string& name, FakeJsThread::Call call) {
    session->registerDomain(name, js.handler(std::move(call)));
    h.sent();
  }

  /** Sends a request and runs its task; returns what the device answered. */
  std::string roundTrip(const std::string& request) {
    h.receive(request);
    js.run();
    return h.only();
  }

  /** Destroys the session on a thread that is not the JS thread, as a runtime teardown does. */
  void destroyElsewhere() {
    std::thread([this] { session.reset(); }).join();
  }
};

std::string request(int id, const std::string& method, const std::string& params = "null") {
  return "{\"id\":" + std::to_string(id) + ",\"method\":\"" + method + "\",\"params\":" + params + "}";
}

std::string thrownBy(const std::function<void()>& action) {
  try {
    action();
  } catch (const std::exception& error) {
    return error.what();
  }
  return "nothing";
}

const std::string removed = "{\"method\":\"Device.domainRemoved\",\"params\":{\"name\":\"AppState\"}}";
const std::string destroyed = "{\"method\":\"Target.destroyed\",\"params\":{\"target\":\"js\",\"generation\":1}}";

} // namespace

// ---- Serving domains ----

TEST(a_session_announces_its_runtime_and_its_domains) {
  Harness h;
  FakeJsThread js;
  h.connect();
  {
    JsSession session(h.core, nullptr);
    CHECK_EQ(session.generation(), 1);
    CHECK_EQ(h.only(), "{\"method\":\"Target.created\",\"params\":{\"target\":\"js\",\"generation\":1}}");
    session.registerDomain("AppState", js.handler([](const auto&, const auto&) { return "{}"; }));
    CHECK_EQ(h.only(), "{\"method\":\"Device.domainAdded\",\"params\":{\"name\":\"AppState\",\"version\":1,"
                       "\"target\":\"js\",\"generation\":1}}");
  }
  CHECK_EQ(h.sent(), (std::vector<std::string>{removed, destroyed}));
}

TEST(a_js_handler_runs_on_the_js_thread_and_its_string_is_the_result) {
  Fixture f;
  std::vector<std::string> seen;
  f.serve("AppState", [&](const std::string& method, const std::string& params) {
    seen = {method, params};
    return "{\"ok\":true}";
  });
  f.h.receive(request(1, "AppState.get", "{\"key\":\"a\"}"));
  CHECK(seen.empty()); // not on the routing thread
  CHECK(f.h.sent().empty());
  CHECK_EQ(f.js.queued(), 1u);
  f.js.run();
  CHECK_EQ(f.h.only(), "{\"id\":1,\"result\":{\"ok\":true}}");
  CHECK_EQ(seen, (std::vector<std::string>{"AppState.get", "{\"key\":\"a\"}"}));
}

TEST(a_handler_that_throws_answers_an_error_exactly_once) {
  Fixture f;
  f.serve("AppState", [](const std::string& method, const std::string&) -> std::string {
    if (method == "AppState.a") throw std::runtime_error("boom");
    if (method == "AppState.b") throw std::runtime_error("InvalidParams: no key");
    throw 7;
  });
  CHECK_EQ(f.roundTrip(request(1, "AppState.a")), "{\"id\":1,\"error\":{\"code\":\"Internal\",\"message\":\"boom\"}}");
  CHECK_EQ(f.roundTrip(request(2, "AppState.b")), "{\"id\":2,\"error\":{\"code\":\"InvalidParams\",\"message\":\"no key\"}}");
  CHECK_EQ(errorOf(f.roundTrip(request(3, "AppState.c"))), "Internal");
  f.js.run();
  f.destroyElsewhere();
  CHECK_EQ(f.h.sent(), (std::vector<std::string>{removed, destroyed})); // nothing was left unanswered
}

TEST(a_result_that_is_not_json_is_an_error) {
  Fixture f;
  f.serve("AppState", [](const auto&, const auto&) { return "undefined"; });
  CHECK_EQ(errorOf(f.roundTrip(request(1, "AppState.get"))), "Internal");
}

TEST(a_request_the_js_thread_cannot_take_or_drops_is_answered_once) {
  Fixture f;
  int calls = 0;
  f.serve("AppState", [&](const auto&, const auto&) {
    calls++;
    return "1";
  });
  f.h.receive(request(1, "AppState.get"));
  f.js.drop();
  CHECK_EQ(errorOf(f.h.only()), "TargetUnavailable");
  f.js.gone = true;
  f.h.receive(request(2, "AppState.get"));
  CHECK_EQ(errorOf(f.h.only()), "TargetUnavailable");
  CHECK_EQ(calls, 0);
}

TEST(names_the_core_refuses_throw) {
  Fixture f;
  const auto answer = [](const auto&, const auto&) { return "1"; };
  f.serve("AppState", answer);
  for (const char* name : {"AppState", "Log", "Device", "not valid"}) {
    CHECK(contains(thrownBy([&] { f.session->registerDomain(name, f.js.handler(answer)); }), "cannot register the domain"));
  }
  CHECK(f.h.sent().empty());
}

TEST(events_are_emitted_for_the_runtime_and_dropped_while_disconnected) {
  Fixture f;
  f.session->emit("AppState", "changed", "{\"n\":1}");
  CHECK_EQ(f.h.only(), "{\"method\":\"AppState.changed\",\"params\":{\"n\":1}}");
  f.session->emit("AppState", "changed", "not json");
  CHECK(f.h.sent().empty());
  f.h.disconnect();
  f.session->emit("AppState", "changed", "{}");
  CHECK(f.h.sent().empty());
}

TEST(the_enabled_listener_hears_of_changes_until_the_session_ends) {
  Fixture f;
  std::vector<std::string> heard;
  f.h.receive(request(1, "Log.enable"));
  f.session->setEnabledListener("Log", [&](bool enabled) { heard.push_back(enabled ? "on" : "off"); });
  f.h.settle();
  CHECK_EQ(heard, std::vector<std::string>{"on"});
  f.h.receive(request(2, "Log.disable"));
  CHECK_EQ(heard, (std::vector<std::string>{"on", "off"}));
  f.destroyElsewhere();
  f.h.receive(request(3, "Log.enable"));
  CHECK_EQ(heard.size(), 2u);
}

// ---- The end of a runtime ----

TEST(destroying_a_session_off_the_js_thread_drops_its_domains_first_and_runs_no_handler_after) {
  Fixture f;
  auto token = std::make_shared<int>(0); // stands for the JS function the handler holds
  std::weak_ptr<int> jsFunction = token;
  int calls = 0;
  f.serve("AppState", [&calls, token](const auto&, const auto&) {
    calls++;
    return "1";
  });
  token.reset();
  f.h.receive(request(7, "AppState.get"));
  Results local;
  f.h.core.call("AppState.get", std::nullopt, local.completion());
  f.h.settle();
  CHECK_EQ(f.js.queued(), 2u);

  f.destroyElsewhere();
  const auto messages = f.h.sent();
  CHECK_EQ(messages.size(), 3u);
  CHECK_EQ(messages[0], removed);
  CHECK(contains(messages[1], "{\"id\":7,\"error\":{\"code\":\"TargetUnavailable\""));
  CHECK_EQ(messages[2], destroyed);
  CHECK_EQ(local.one(), "TargetUnavailable: the JS runtime was destroyed");

  f.js.run(); // tasks that were queued before the end
  CHECK_EQ(calls, 0);
  CHECK(f.h.sent().empty());
  CHECK(jsFunction.expired());
  f.h.receive(request(8, "AppState.get"));
  CHECK_EQ(errorOf(f.h.only()), "TargetUnavailable");
  CHECK_EQ(f.js.queued(), 0u);
}

TEST(destroying_a_session_does_not_wait_for_a_running_handler) {
  Fixture f;
  std::atomic<bool> entered{false};
  std::promise<void> release;
  auto released = release.get_future().share();
  int index = -1;
  const uint8_t byte = 1;
  f.serve("AppState", [&](const auto&, const auto&) {
    index = f.session ? f.session->sendBlob(&byte, 1) : -2;
    entered = true;
    released.wait();
    return "1";
  });
  f.h.receive(request(1, "AppState.get"));
  std::thread jsThread([&] { f.js.run(); });
  await([&] { return entered.load(); });

  f.destroyElsewhere(); // returns although the handler has not
  const auto messages = f.h.sent();
  CHECK_EQ(messages.size(), 3u);
  CHECK_EQ(messages[2], destroyed);

  release.set_value();
  jsThread.join();
  CHECK_EQ(index, 0);
  CHECK(f.sink->opened.empty()); // no channel for a reply nobody will get
  CHECK(f.h.sent().empty());
}

TEST(every_request_is_answered_once_while_a_session_ends) {
  for (int round = 0; round < 100; round++) {
    Fixture f;
    f.serve("AppState", [](const auto&, const auto&) { return "1"; });
    constexpr int requests = 20;
    std::atomic<bool> done{false};
    std::thread socket([&] {
      for (int i = 1; i <= requests; i++) f.h.core.transportText(f.h.connection, request(i, "AppState.get"));
    });
    std::thread jsThread([&] {
      while (!done.load()) f.js.run();
    });
    f.destroyElsewhere();
    socket.join();
    f.h.settle();
    done = true;
    jsThread.join();
    f.js.run();

    std::map<std::string, int> answers;
    for (const auto& message : f.h.sent()) {
      if (message.starts_with("{\"id\":")) answers[message.substr(0, message.find(','))]++;
    }
    CHECK_EQ(answers.size(), static_cast<size_t>(requests));
    for (const auto& [id, count] : answers) CHECK_EQ(count, 1);
  }
}

// ---- sendBlob (D-9) ----

TEST(send_blob_outside_a_handler_throws) {
  Fixture f;
  const uint8_t byte = 1;
  const auto send = [&] { f.session->sendBlob(&byte, 1); };
  CHECK(contains(thrownBy(send), "only while a handler"));
  f.serve("AppState", [](const auto&, const auto&) { return "1"; });
  f.roundTrip(request(1, "AppState.get"));
  CHECK(contains(thrownBy(send), "only while a handler")); // and after one returned

  JsSession other(f.h.core, f.sink);
  f.h.sent();
  std::string fromOther;
  f.serve("Other", [&](const auto&, const auto&) {
    fromOther = thrownBy([&] { other.sendBlob(&byte, 1); });
    return "1";
  });
  f.roundTrip(request(2, "Other.get"));
  CHECK(contains(fromOther, "only while a handler")); // another session's handler does not count
  CHECK(f.sink->opened.empty());
}

TEST(send_blob_inside_a_handler_puts_copies_on_channels_of_the_reply) {
  Fixture f;
  bool answeredBeforeOpen = false;
  f.sink->onOpen = [&] { answeredBeforeOpen = answeredBeforeOpen || !f.h.transport->take().empty(); };
  f.serve("AppState", [&](const auto&, const auto&) {
    std::vector<uint8_t> bytes{1, 2, 3};
    const int first = f.session->sendBlob(bytes.data(), bytes.size());
    bytes.assign({9, 9, 9}); // the first blob was copied
    const int second = f.session->sendBlob(bytes.data(), bytes.size());
    const int empty = f.session->sendBlob(nullptr, 0);
    return "{\"a\":{\"channel\":" + std::to_string(first) + "},\"b\":{\"channel\":" + std::to_string(second) +
           "},\"c\":{\"channel\":" + std::to_string(empty) + "}}";
  });
  CHECK_EQ(f.roundTrip(request(1, "AppState.get")),
           "{\"id\":1,\"result\":{\"a\":{\"channel\":0},\"b\":{\"channel\":1},\"c\":{\"channel\":2}},"
           "\"channels\":[\"blob-1\",\"blob-2\",\"blob-3\"]}");
  CHECK(!answeredBeforeOpen);
  CHECK(f.sink->opened[0] == (std::vector<uint8_t>{1, 2, 3}));
  CHECK(f.sink->opened[1] == (std::vector<uint8_t>{9, 9, 9}));
  CHECK(f.sink->opened[2].empty());
  // The next reply starts with no blobs.
  f.serve("Plain", [](const auto&, const auto&) { return "1"; });
  CHECK_EQ(f.roundTrip(request(2, "Plain.get")), "{\"id\":2,\"result\":1}");
}

TEST(a_handler_that_fails_after_send_blob_opens_no_channel) {
  Fixture f;
  const uint8_t byte = 1;
  f.serve("AppState", [&](const std::string& method, const auto&) -> std::string {
    f.session->sendBlob(&byte, 1);
    if (method == "AppState.throw") throw std::runtime_error("boom");
    return "not json";
  });
  CHECK_EQ(errorOf(f.roundTrip(request(1, "AppState.throw"))), "Internal");
  CHECK_EQ(errorOf(f.roundTrip(request(2, "AppState.garbage"))), "Internal");
  CHECK(f.sink->opened.empty());
}

TEST(blobs_that_cannot_be_sent_are_errors) {
  Fixture f;
  const uint8_t byte = 1;
  f.serve("AppState", [&](const std::string& method, const auto&) {
    if (method == "AppState.detached") f.session->sendBlob(nullptr, 1);
    const size_t count = method == "AppState.many" ? JsSession::kMaxBlobsPerReply + 1 : 1;
    for (size_t i = 0; i < count; i++) f.session->sendBlob(&byte, 1);
    return "1";
  });
  CHECK(contains(f.roundTrip(request(1, "AppState.detached")), "detached"));
  CHECK(contains(f.roundTrip(request(2, "AppState.many")), "at most 64 blobs"));
  CHECK(f.sink->opened.empty());
  f.sink->capacity = 0;
  CHECK(contains(f.roundTrip(request(3, "AppState.get")), "could not open a channel"));
}

TEST(send_blob_without_a_sink_throws) {
  Harness h;
  FakeJsThread js;
  h.connect();
  JsSession session(h.core, nullptr);
  const uint8_t byte = 1;
  session.registerDomain("AppState", js.handler([&](const auto&, const auto&) {
    session.sendBlob(&byte, 1);
    return "1";
  }));
  h.sent();
  h.receive(request(1, "AppState.get"));
  js.run();
  CHECK(contains(h.only(), "binary channels are not available"));
}

// ---- state() ----

TEST(core_state_is_the_device_state) {
  Fixture f;
  f.serve("AppState", [](const auto&, const auto&) { return "1"; });
  const std::string state = coreState(f.h.core, 20s);
  CHECK(json::isValid(state));
  CHECK(contains(state, "\"generation\":1"));
  CHECK(contains(state, "{\"name\":\"AppState\",\"version\":1,\"kind\":\"js\"}"));
}

TEST(core_state_gives_up_on_a_busy_routing_thread_instead_of_hanging) {
  Harness h;
  std::promise<void> release;
  auto released = release.get_future().share();
  std::string fromRoutingThread;
  h.core.routingThread().post([&] {
    fromRoutingThread = coreState(h.core, 20s); // would wait for itself
    released.wait();
  });
  CHECK_EQ(coreState(h.core, 10ms), "null");
  release.set_value();
  h.settle();
  CHECK_EQ(fromRoutingThread, "null");
}

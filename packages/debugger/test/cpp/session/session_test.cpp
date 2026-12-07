// JsSession on the core's host harness, with a fake JS thread and a fake link.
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

/** What a link channel was told to do. */
struct FakeChannel {
  std::string name;
  std::vector<uint8_t> bytes;
  int writes = 0;
  bool ended = false;
  bool stopped = false;
  bool aborted = false;
  std::function<void()> onWrite;

  const std::string& id() const { return name; }
  void write(std::vector<uint8_t> data) {
    if (onWrite) onWrite();
    writes++;
    bytes = std::move(data);
  }
  void end() { ended = true; }
  void stop() { stopped = ended; } // only after the end
  void abort() { aborted = true; }

  bool sent() const { return writes == 1 && ended && stopped && !aborted; }
  bool resetUnused() const { return writes == 0 && !ended && aborted; }
};

/** Stands for the core with a link, behind the sink the app uses (`ChannelBlobSink`). */
struct FakeLink {
  /** The request of every `openChannel` call. */
  std::vector<Request> requests;
  std::vector<std::shared_ptr<FakeChannel>> channels;
  size_t capacity = 1000;
  /** False for a request whose socket is gone. */
  std::function<bool(const Request&)> socketOpen;
  std::function<void()> onOpen;
  std::function<void()> onWrite;

  std::shared_ptr<FakeChannel> openChannel(const Request& request) {
    requests.push_back(request);
    if (onOpen) onOpen();
    if (socketOpen && !socketOpen(request)) return nullptr;
    if (channels.size() >= capacity) return nullptr;
    auto channel = std::make_shared<FakeChannel>();
    channel->name = "blob-" + std::to_string(channels.size() + 1);
    channel->onWrite = onWrite;
    channels.push_back(channel);
    return channel;
  }
};

struct Fixture {
  Harness h;
  FakeJsThread js;
  FakeLink link;
  std::shared_ptr<BlobSink> sink = std::make_shared<ChannelBlobSink<FakeLink>>(link);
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
  f.h.disconnect();
  f.session->emit("AppState", "changed", "{}"); // no error: the app cannot know
  CHECK(f.h.sent().empty());
}

TEST(emitting_invalid_json_or_a_bad_name_throws_connected_or_not) {
  Fixture f;
  const auto check = [&] {
    for (const char* json : {"not json", "", "{"}) {
      CHECK(contains(thrownBy([&] { f.session->emit("AppState", "changed", json); }), "not valid JSON"));
    }
    for (const char* domain : {"", "appState", "App.State", "Device", "Target", "Hub"}) {
      CHECK(contains(thrownBy([&] { f.session->emit(domain, "changed", "{}"); }), "cannot emit"));
    }
    CHECK(contains(thrownBy([&] { f.session->emit("AppState", "", "{}"); }), "event name is empty"));
  };
  check();
  CHECK(f.h.sent().empty());
  f.h.disconnect();
  check();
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
  CHECK(f.link.requests.empty()); // no channel for a reply nobody will get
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
  CHECK(f.link.requests.empty());
}

TEST(send_blob_inside_a_handler_puts_copies_on_channels_of_the_reply) {
  Fixture f;
  bool answeredBeforeWrite = false;
  const auto look = [&] { answeredBeforeWrite = answeredBeforeWrite || !f.h.transport->take().empty(); };
  f.link.onOpen = look;
  f.link.onWrite = look;
  f.serve("AppState", [&](const auto&, const auto&) {
    std::vector<uint8_t> bytes{1, 2, 3};
    const int first = f.session->sendBlob(bytes.data(), bytes.size());
    bytes.assign({9, 9, 9}); // the first blob was copied
    const int second = f.session->sendBlob(bytes.data(), bytes.size());
    const int empty = f.session->sendBlob(nullptr, 0);
    return "{\"a\":{\"channel\":" + std::to_string(first) + "},\"b\":{\"channel\":" + std::to_string(second) +
           "},\"c\":{\"channel\":" + std::to_string(empty) + "}}";
  });
  CHECK_EQ(f.roundTrip(request(1, "AppState.get", "{\"n\":1}")),
           "{\"id\":1,\"result\":{\"a\":{\"channel\":0},\"b\":{\"channel\":1},\"c\":{\"channel\":2}},"
           "\"channels\":[\"blob-1\",\"blob-2\",\"blob-3\"]}");
  CHECK(!answeredBeforeWrite);
  CHECK_EQ(f.link.requests.size(), 3u);
  for (const auto& asked : f.link.requests) { // each channel is opened for the request being answered
    CHECK_EQ(asked.method, "AppState.get");
    CHECK_EQ(asked.params, "{\"n\":1}");
  }
  for (const auto& channel : f.link.channels) CHECK(channel->sent());
  CHECK(f.link.channels[0]->bytes == (std::vector<uint8_t>{1, 2, 3}));
  CHECK(f.link.channels[1]->bytes == (std::vector<uint8_t>{9, 9, 9}));
  CHECK(f.link.channels[2]->bytes.empty());
  // The next reply starts with no blobs.
  f.serve("Plain", [](const auto&, const auto&) { return "1"; });
  CHECK_EQ(f.roundTrip(request(2, "Plain.get")), "{\"id\":2,\"result\":1}");
}

TEST(a_reconnect_while_a_handler_runs_opens_no_channel_on_the_new_socket) {
  Fixture f;
  f.link.socketOpen = [&](const Request& asked) { return asked.connection == f.h.connection; };
  const uint8_t byte = 1;
  bool reconnect = true;
  f.serve("AppState", [&](const auto&, const auto&) {
    f.session->sendBlob(&byte, 1);
    if (std::exchange(reconnect, false)) {
      f.h.disconnect();
      f.h.open();
      f.h.sent(); // the greeting
    }
    return "{\"channel\":0}";
  });
  const uint64_t old = f.h.connection;
  f.h.receive(request(1, "AppState.get"));
  f.js.run();
  CHECK_EQ(f.link.requests.size(), 1u);
  CHECK_EQ(f.link.requests[0].connection, old); // the old request, not whatever the socket is now
  CHECK(f.link.channels.empty());
  CHECK(f.h.sent().empty()); // its reply is dropped with its socket

  CHECK_EQ(f.roundTrip(request(2, "AppState.get")),
           "{\"id\":2,\"result\":{\"channel\":0},\"channels\":[\"blob-1\"]}");
}

TEST(a_channel_that_cannot_be_opened_aborts_the_ones_already_opened) {
  Fixture f;
  const uint8_t byte = 1;
  f.serve("AppState", [&](const auto&, const auto&) {
    for (int i = 0; i < 3; i++) f.session->sendBlob(&byte, 1);
    return "1";
  });
  f.link.capacity = 2;
  CHECK_EQ(f.roundTrip(request(1, "AppState.get")),
           "{\"id\":1,\"error\":{\"code\":\"Internal\",\"message\":\"could not open a channel for a blob\"}}");
  CHECK_EQ(f.link.channels.size(), 2u);
  for (const auto& channel : f.link.channels) CHECK(channel->resetUnused());
}

TEST(a_sink_that_throws_leaves_no_channel_open) {
  Fixture f;
  const uint8_t byte = 1;
  f.serve("AppState", [&](const auto&, const auto&) {
    for (int i = 0; i < 2; i++) f.session->sendBlob(&byte, 1);
    return "1";
  });
  f.link.onOpen = [&] {
    if (f.link.requests.size() == 2) throw std::runtime_error("no memory");
  };
  CHECK_EQ(errorOf(f.roundTrip(request(1, "AppState.get"))), "Internal");
  CHECK_EQ(f.link.channels.size(), 1u);
  CHECK(f.link.channels[0]->resetUnused());
}

TEST(a_runtime_that_ends_before_the_reply_goes_out_aborts_its_channels) {
  Fixture f;
  const uint8_t byte = 1;
  f.serve("AppState", [&](const auto&, const auto&) {
    for (int i = 0; i < 2; i++) f.session->sendBlob(&byte, 1);
    return "1";
  });
  // The handler has returned and the channels are being opened.
  f.link.onOpen = [&] {
    if (f.link.requests.size() == 2) f.destroyElsewhere();
  };
  f.h.receive(request(1, "AppState.get"));
  f.js.run();
  const auto messages = f.h.sent();
  CHECK_EQ(messages.size(), 3u);
  CHECK(contains(messages[1], "{\"id\":1,\"error\":{\"code\":\"TargetUnavailable\""));
  CHECK_EQ(messages[2], destroyed);
  CHECK_EQ(f.link.channels.size(), 2u);
  for (const auto& channel : f.link.channels) CHECK(channel->resetUnused());
}

TEST(a_runtime_cannot_end_while_a_reply_with_channels_goes_out) {
  Fixture f;
  const uint8_t byte = 1;
  f.serve("AppState", [&](const auto&, const auto&) {
    f.session->sendBlob(&byte, 1);
    return "1";
  });
  std::thread teardown;
  f.link.onWrite = [&] {
    teardown = std::thread([&] { f.session.reset(); });
    std::this_thread::sleep_for(50ms); // time for a teardown that does not wait to overtake the reply
  };
  f.h.receive(request(1, "AppState.get"));
  f.js.run();
  teardown.join();
  const auto messages = f.h.sent();
  CHECK_EQ(messages.size(), 3u);
  CHECK_EQ(messages[0], "{\"id\":1,\"result\":1,\"channels\":[\"blob-1\"]}");
  CHECK_EQ(messages[1], removed);
  CHECK_EQ(messages[2], destroyed);
  CHECK(f.link.channels[0]->sent());
}

TEST(a_reply_too_large_to_send_opens_no_channel) {
  Fixture f;
  const uint8_t byte = 1;
  size_t length = kMaxMessageBytes;
  f.serve("AppState", [&](const auto&, const auto&) {
    f.session->sendBlob(&byte, 1);
    return "\"" + std::string(length, 'a') + "\"";
  });
  CHECK(contains(f.roundTrip(request(1, "AppState.get")), "larger than 1 MiB"));
  CHECK(f.link.requests.empty()); // no OPEN went out, and no RESET after it
  // Just under the limit still goes out.
  length = kMaxMessageBytes - 100;
  CHECK(contains(f.roundTrip(request(2, "AppState.get")), "\"channels\":[\"blob-1\"]"));
}

TEST(a_sink_whose_channels_cannot_be_aborted_does_not_end_the_process) {
  struct NoAbort : BlobSink {
    int opened = 0;
    std::optional<BlobChannel> open(const Request&) override {
      if (opened++ > 0) return std::nullopt;
      return BlobChannel{"only", {}, {}};
    }
  };
  Harness h;
  FakeJsThread js;
  h.connect();
  JsSession session(h.core, std::make_shared<NoAbort>());
  const uint8_t byte = 1;
  session.registerDomain("AppState", js.handler([&](const auto&, const auto&) {
    for (int i = 0; i < 2; i++) session.sendBlob(&byte, 1);
    return "1";
  }));
  h.sent();
  h.receive(request(1, "AppState.get"));
  js.run();
  CHECK_EQ(errorOf(h.only()), "Internal");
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
  CHECK(f.link.requests.empty());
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
  CHECK(f.link.requests.empty());
  f.link.capacity = 0;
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

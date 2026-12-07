// The router, registry, enable tracking, pending calls and JS domains.
#include "support.hpp"

#include <future>

using namespace test;
using namespace std::chrono_literals;

// ---- hello and the connection ----

TEST(hello_is_the_first_message_and_lists_native_domains) {
  Harness h;
  CHECK(h.core.registerDomain("Log", 2, echo()));
  CHECK(h.core.registerDomain("AcmeStore", 1, echo()));
  h.open();
  const auto messages = h.sent();
  CHECK_EQ(messages.size(), 1u);
  const std::string& hello = messages[0];
  CHECK(hello.starts_with("{\"method\":\"Device.hello\",\"params\":{\"protocol\":1,\"link\":1,\"connectionId\":\""));
  CHECK(contains(hello,
                 "\"identity\":{\"platform\":\"ios\",\"appId\":\"dev.example.app\",\"stableId\":\"IDFV-1\","
                 "\"name\":\"Test \\\"Phone\\\"\",\"model\":\"iPhone18,1\",\"osVersion\":\"27.2\",\"pid\":42}"));
  CHECK(contains(hello, "\"domains\":[{\"name\":\"AcmeStore\",\"version\":1},{\"name\":\"Log\",\"version\":2}]}}"));
  CHECK(json::isValid(hello));
}

TEST(hello_carries_the_optional_labels_and_repairs_invalid_utf8) {
  auto device = identity();
  device.simulatorUdid = "05CD";
  device.avdName = "Pixel_8";
  device.name = "bad\xff name \xed\xa0\x80";
  const std::string hello = buildHello("c", "p", device, {});
  CHECK(json::isValid(hello));
  CHECK(contains(hello, "\"simulatorUdid\":\"05CD\",\"avdName\":\"Pixel_8\",\"pid\":42"));
  CHECK(contains(hello, "bad\xEF\xBF\xBD name \xEF\xBF\xBD\xEF\xBF\xBD\xEF\xBF\xBD"));
}

TEST(a_new_socket_gets_a_new_connection_id_and_the_same_process_id) {
  Harness h;
  const auto field = [](const std::string& text, const std::string& key) {
    const size_t at = text.find("\"" + key + "\":\"") + key.size() + 4;
    return text.substr(at, text.find('"', at) - at);
  };
  h.open();
  const std::string first = h.only();
  h.disconnect();
  h.open();
  const std::string second = h.only();
  CHECK_EQ(field(first, "processId"), field(second, "processId"));
  CHECK(field(first, "connectionId") != field(second, "connectionId"));
  CHECK_EQ(field(first, "connectionId").size(), 32u);
}

TEST(a_socket_without_identity_is_closed) {
  FakeClock clock;
  Core core(Core::Options{clock.function(), [](const std::string&) {}});
  auto transport = std::make_shared<FakeTransport>();
  CHECK_EQ(core.transportOpened(transport, "ws://x"), 0u);
  CHECK_EQ(transport->closedWith(), 1011);
  CHECK(transport->take().empty());
}

TEST(native_domains_registered_after_hello_are_announced) {
  Harness h;
  h.connect();
  CHECK(h.core.registerDomain("Late", 3, echo()));
  CHECK_EQ(h.only(), "{\"method\":\"Device.domainAdded\",\"params\":{\"name\":\"Late\",\"version\":3}}");
}

TEST(native_domains_unregistered_after_hello_are_announced) {
  Harness h;
  CHECK(h.core.registerDomain("Acme", 1, echo()));
  h.connect();
  CHECK(h.core.unregisterDomain("Acme"));
  CHECK_EQ(h.only(), "{\"method\":\"Device.domainRemoved\",\"params\":{\"name\":\"Acme\"}}");
  CHECK(!h.core.unregisterDomain("Acme"));
  CHECK(h.sent().empty());
  CHECK(h.core.registerDomain("Acme", 2, echo()));
  CHECK_EQ(h.only(), "{\"method\":\"Device.domainAdded\",\"params\":{\"name\":\"Acme\",\"version\":2}}");

  h.disconnect();
  CHECK(h.core.unregisterDomain("Acme"));
  h.open();
  CHECK(contains(h.only(), "\"domains\":[]")); // nothing is replayed
}

TEST(negative_versions_are_refused) {
  Harness h;
  h.connect();
  const int runtime = h.core.runtimeCreated();
  h.sent();
  CHECK(!h.core.registerDomain("Acme", -1, echo()));
  CHECK(!h.core.registerJsDomain(runtime, "AppState", -1, echo()));
  CHECK(h.sent().empty());
  CHECK(h.core.registerDomain("Acme", 0, echo()));
  CHECK(h.core.registerJsDomain(runtime, "AppState", 0, echo()));
  CHECK_EQ(h.sent().size(), 2u);
}

TEST(connect_asks_the_connector_unless_already_connected_to_the_url) {
  Harness h;
  std::vector<std::string> asked;
  h.core.connect("ws://early"); // before the platform installed its connector
  h.core.setConnector([&](const std::string& url) { asked.push_back(url); });
  CHECK_EQ(asked, std::vector<std::string>{"ws://early"});
  h.core.connect("ws://localhost:9230/device");
  CHECK_EQ(asked.size(), 2u);
  h.connect();
  h.core.connect("ws://localhost:9230/device");
  CHECK_EQ(asked.size(), 2u);
  h.core.connect("ws://other");
  CHECK_EQ(asked.size(), 3u);
}

TEST(a_second_socket_replaces_the_first_and_old_callbacks_are_ignored) {
  Harness h;
  CHECK(h.core.registerDomain("Echo", 1, echo()));
  h.connect();
  const auto first = h.transport;
  const uint64_t stale = h.connection;
  h.connect();
  CHECK_EQ(first->closedWith(), 1000);
  h.core.transportClosed(stale);
  h.core.transportText(stale, "{\"id\":1,\"method\":\"Echo.it\"}");
  CHECK(h.sent().empty());
  h.receive("{\"id\":2,\"method\":\"Echo.it\"}");
  CHECK_EQ(h.only(), "{\"id\":2,\"result\":null}");
}

// ---- Registry and routing ----

TEST(domain_names_are_checked_and_unique) {
  Harness h;
  CHECK(h.core.registerDomain("Acme2", 1, echo()));
  CHECK(!h.core.registerDomain("Acme2", 1, echo()));
  for (const char* name : {"", "acme", "Acme.x", "Acme Store", "Ac-me", "2Acme", "Device", "Target", "Hub"}) {
    CHECK(!h.core.registerDomain(name, 1, echo()));
  }
  CHECK(!h.core.registerDomain("Empty", 1, Handler{}));
  CHECK(h.core.registerDomain("Screenshot", 1, echo())); // built-in domains are native core code
}

TEST(unregistered_domains_stop_answering) {
  Harness h;
  h.connect();
  CHECK(!h.core.unregisterDomain("Acme"));
  CHECK(h.core.registerDomain("Acme", 1, echo()));
  h.sent();
  CHECK(h.core.unregisterDomain("Acme"));
  CHECK(!h.core.unregisterDomain("Acme"));
  h.sent();
  h.receive("{\"id\":1,\"method\":\"Acme.it\"}");
  CHECK_EQ(errorOf(h.only()), "TargetUnavailable");
  CHECK(h.core.registerDomain("Acme", 1, echo()));
}

TEST(requests_are_routed_by_domain_and_params_stay_exact) {
  Harness h;
  std::string method;
  CHECK(h.core.registerDomain("Echo", 1, [&](const Request& request, Responder respond) {
    method = request.method;
    respond(Result::success(request.params));
  }));
  h.connect();
  h.receive(
      "{\"id\":7,\"method\":\"Echo.deep.er\",\"params\":{\"big\":123456789012345678901234567890,"
      "\"f\":1.50,\"s\":\"zażółć 🎉\\u0000\"}}");
  CHECK_EQ(method, "Echo.deep.er");
  CHECK_EQ(h.only(), "{\"id\":7,\"result\":{\"big\":123456789012345678901234567890,\"f\":1.50,\"s\":\"zażółć 🎉\\u0000\"}}");
  h.receive("{\"method\":\"Echo.it\",\"id\":8}");
  CHECK_EQ(h.only(), "{\"id\":8,\"result\":null}");
}

TEST(channels_travel_with_requests_and_responses) {
  Harness h;
  std::vector<std::string> received;
  CHECK(h.core.registerDomain("Screenshot", 1, [&](const Request& request, Responder respond) {
    received = request.channels;
    respond(Result::success("{\"png\":{\"channel\":0}}", {"c41"}));
  }));
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Screenshot.capture\",\"channels\":[\"a9f\"]}");
  CHECK_EQ(received, std::vector<std::string>{"a9f"});
  CHECK_EQ(h.only(), "{\"id\":1,\"result\":{\"png\":{\"channel\":0}},\"channels\":[\"c41\"]}");
}

TEST(routing_errors) {
  Harness h;
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Nobody.home\"}");
  CHECK_EQ(errorOf(h.only()), "TargetUnavailable");
  h.receive("{\"id\":2,\"method\":\"nodot\"}");
  CHECK_EQ(errorOf(h.only()), "MethodNotFound");
  h.receive("{\"id\":3,\"method\":\"Device.nothing\"}");
  CHECK_EQ(errorOf(h.only()), "MethodNotFound");
  h.receive("{\"id\":4,\"method\":\"Target.enable\"}");
  CHECK_EQ(errorOf(h.only()), "MethodNotFound");
  h.receive("{\"id\":5,\"method\":\"acme.enable\"}");
  CHECK_EQ(errorOf(h.only()), "MethodNotFound");
  CHECK(!h.core.isEnabled("acme"));
}

TEST(device_state_reports_the_registry) {
  Harness h;
  CHECK(h.core.registerDomain("Acme", 1, echo()));
  const int runtime = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(runtime, "AppState", 2, echo()));
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Device.state\"}");
  const std::string state = h.only();
  CHECK(contains(state, "\"connected\":true"));
  CHECK(contains(state, "{\"name\":\"Acme\",\"version\":1,\"kind\":\"native\"}"));
  CHECK(contains(state, "{\"name\":\"AppState\",\"version\":2,\"kind\":\"js\"}"));
  CHECK(json::isValid(state));
}

TEST(text_that_is_not_a_message_is_ignored) {
  Harness h;
  CHECK(h.core.registerDomain("Echo", 1, echo()));
  h.connect();
  for (const char* text :
       {"", "{", "[1]", "null", "{}", "{\"id\":1.5,\"method\":\"Echo.it\"}", "{\"id\":\"1\",\"method\":\"Echo.it\"}",
        "{\"id\":null,\"method\":\"Echo.it\"}", "{\"method\":7}", "{\"method\":\"Echo.it\\u0000\",\"id\":1}",
        "{\"id\":1,\"method\":\"Echo.it\",\"channels\":[1]}", "{\"id\":1,\"method\":\"Echo.it\"} x",
        "{\"id\":1,\"method\":\"Echo.it\",\"params\":NaN}", "{\"id\":1,\"method\":\"Echo.it\",\"params\":\"\xff\"}"}) {
    h.receive(text);
  }
  CHECK(h.sent().empty());
}

TEST(handler_failures_become_error_responses) {
  Harness h;
  CHECK(h.core.registerDomain("Bad", 1, [](const Request& request, Responder respond) {
    if (request.method == "Bad.json") return respond(Result::success("{nope"));
    if (request.method == "Bad.throw") throw std::runtime_error("boom");
    respond(Result::failure(ErrorCode::InvalidParams, "say \"what\"\n"));
  }));
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Bad.json\"}");
  CHECK_EQ(errorOf(h.only()), "Internal");
  h.receive("{\"id\":2,\"method\":\"Bad.throw\"}");
  CHECK_EQ(h.only(), "{\"id\":2,\"error\":{\"code\":\"Internal\",\"message\":\"boom\"}}");
  h.receive("{\"id\":3,\"method\":\"Bad.params\"}");
  CHECK_EQ(h.only(), "{\"id\":3,\"error\":{\"code\":\"InvalidParams\",\"message\":\"say \\\"what\\\"\\n\"}}");
}

// ---- Sizes ----

TEST(messages_are_at_most_one_mebibyte) {
  Harness h;
  const std::string big = "\"" + std::string(kMaxMessageBytes, 'a') + "\"";
  CHECK(h.core.registerDomain("Big", 1, [&](const Request&, Responder respond) { respond(Result::success(big)); }));
  int events = 0;
  CHECK(h.core.subscribe("Hub.broadcast", [&](const std::string&, const std::string&) { events++; }) > 0);
  h.connect();

  h.receive("{\"id\":1,\"method\":\"Big.get\"}");
  CHECK_EQ(errorOf(h.only()), "Internal");
  h.receive("{\"id\":2,\"method\":\"Big.get\",\"params\":" + big + "}");
  CHECK_EQ(errorOf(h.only()), "InvalidParams");
  h.receive("{\"method\":\"Hub.broadcast\",\"params\":" + big + "}");
  CHECK_EQ(events, 0);
  CHECK(!h.core.emit("Big", "event", big));

  Results results;
  h.core.call("Hub.upload", big, results.completion());
  h.settle();
  CHECK(results.one().starts_with("InvalidParams: "));
  CHECK(h.sent().empty());

  h.core.call("Hub.download", std::nullopt, results.completion());
  h.sent();
  h.receive("{\"id\":2,\"result\":" + big + "}");
  CHECK(results.one().starts_with("Internal: "));

  // Exactly 1 MiB still goes out.
  const size_t overhead = std::string("{\"method\":\"Big.event\",\"params\":\"\"}").size();
  CHECK(h.core.emit("Big", "event", "\"" + std::string(kMaxMessageBytes - overhead, 'a') + "\""));
  CHECK_EQ(h.only().size(), kMaxMessageBytes);
}

TEST(frames_over_16_mebibytes_close_the_socket) {
  Harness h;
  h.connect();
  h.core.transportText(h.connection, std::string(kMaxFrameBytes + 1, ' '));
  CHECK_EQ(h.transport->closedWith(), 1009);
  CHECK(!h.core.emit("Acme", "gone", std::nullopt));

  h.connect();
  h.core.transportBinary(h.connection, std::vector<uint8_t>(kMaxFrameBytes + 1));
  CHECK_EQ(h.transport->closedWith(), 1009);
}

// ---- Events ----

TEST(emit_sends_while_connected_and_drops_otherwise) {
  Harness h;
  CHECK(!h.core.emit("Acme", "early", "{}"));
  h.connect();
  CHECK(h.sent().empty()); // not replayed
  CHECK(h.core.emit("Acme", "saved", "{\"n\":1}"));
  CHECK_EQ(h.only(), "{\"method\":\"Acme.saved\",\"params\":{\"n\":1}}");
  CHECK(h.core.emit("Acme", "bare", std::nullopt, {"c1"}));
  CHECK_EQ(h.only(), "{\"method\":\"Acme.bare\",\"channels\":[\"c1\"]}");
  CHECK(!h.core.emit("Acme", "broken", "{"));
  CHECK(!h.core.emit("Acme", "", std::nullopt));
  CHECK(!h.core.emit("acme", "x", std::nullopt));
  for (const char* domain : {"Device", "Target", "Hub"}) CHECK(!h.core.emit(domain, "spoof", std::nullopt));
  h.disconnect();
  CHECK(!h.core.emit("Acme", "late", "{}"));
  CHECK(h.sent().empty());
}

TEST(subscribers_get_the_events_they_asked_for_until_they_leave) {
  Harness h;
  std::vector<std::string> first;
  std::vector<std::string> second;
  const int a = h.core.subscribe("Hub.broadcast", [&](const std::string& event, const std::string& params) {
    first.push_back(event + " " + params);
  });
  const int b = h.core.subscribe("Hub.broadcast", [&](const std::string&, const std::string& params) {
    second.push_back(params);
  });
  CHECK(a > 0 && b > 0 && a != b);
  for (const char* event : {"nodot", "acme.x", "Ac-me.x", ".x", "Acme.", ""}) {
    CHECK_EQ(h.core.subscribe(event, [](const std::string&, const std::string&) {}), -1);
  }
  h.connect();
  h.receive("{\"method\":\"Hub.broadcast\",\"params\":{\"n\":1}}");
  h.receive("{\"method\":\"Hub.other\"}");
  CHECK(h.core.unsubscribe(a));
  CHECK(!h.core.unsubscribe(a));
  h.receive("{\"method\":\"Hub.broadcast\"}");
  CHECK_EQ(first, std::vector<std::string>{"Hub.broadcast {\"n\":1}"});
  CHECK_EQ(second, (std::vector<std::string>{"{\"n\":1}", "null"}));
  CHECK(h.sent().empty());
}

// ---- Enable tracking ----

TEST(enable_and_disable_are_tracked_and_the_owner_is_told_of_changes) {
  Harness h;
  int handled = 0;
  CHECK(h.core.registerDomain("Log", 1, [&](const Request&, Responder respond) {
    handled++;
    respond(Result::success());
  }));
  std::vector<std::string> changes;
  h.core.setEnabledListener("Log", [&](bool enabled) { changes.push_back(enabled ? "on" : "off"); });
  h.connect();

  for (int id = 1; id <= 2; id++) {
    h.receive("{\"id\":" + std::to_string(id) + ",\"method\":\"Log.enable\"}");
    CHECK_EQ(h.only(), "{\"id\":" + std::to_string(id) + ",\"result\":{}}");
    CHECK(h.core.isEnabled("Log"));
  }
  h.receive("{\"id\":3,\"method\":\"Log.disable\"}");
  h.receive("{\"id\":4,\"method\":\"Log.disable\"}");
  CHECK(!h.core.isEnabled("Log"));
  CHECK_EQ(changes, (std::vector<std::string>{"on", "off"}));
  CHECK_EQ(handled, 0);
}

TEST(a_domain_can_be_enabled_before_anyone_registers_it) {
  Harness h;
  h.connect();
  h.receive("{\"id\":1,\"method\":\"AppState.enable\"}");
  CHECK_EQ(h.only(), "{\"id\":1,\"result\":{}}");
  h.receive("{\"id\":2,\"method\":\"AcmeNative.enable\"}");
  h.receive("{\"id\":3,\"method\":\"AcmeGone.enable\"}");
  h.receive("{\"id\":4,\"method\":\"AcmeGone.disable\"}");
  h.receive("{\"id\":5,\"method\":\"AcmeNever.disable\"}");
  CHECK_EQ(h.sent().size(), 4u);
  CHECK(h.core.isEnabled("AppState"));
  CHECK(!h.core.isEnabled("AcmeGone"));

  const int runtime = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(runtime, "AppState", 1, echo()));
  std::vector<std::string> js;
  h.core.setJsEnabledListener(runtime, "AppState", [&](bool enabled) { js.push_back(enabled ? "1" : "0"); });
  CHECK(h.core.registerDomain("AcmeNative", 1, echo()));
  std::vector<std::string> native;
  h.core.setEnabledListener("AcmeNative", [&](bool enabled) { native.push_back(enabled ? "1" : "0"); });
  h.settle();
  CHECK_EQ(js, std::vector<std::string>{"1"});
  CHECK_EQ(native, std::vector<std::string>{"1"});

  // The socket takes the enables with it, registered or not.
  h.connect();
  h.receive("{\"id\":1,\"method\":\"AcmeLater.enable\"}");
  h.disconnect();
  for (const char* name : {"AppState", "AcmeNative", "AcmeLater"}) CHECK(!h.core.isEnabled(name));
  h.core.setEnabledListener("AcmeLater", [&](bool enabled) { native.push_back(enabled ? "1" : "0"); });
  h.settle();
  CHECK_EQ(js, (std::vector<std::string>{"1", "0"}));
  CHECK_EQ(native, (std::vector<std::string>{"1", "0"}));
}

TEST(a_late_listener_learns_the_state_and_a_closed_socket_disables_everything) {
  Harness h;
  CHECK(h.core.registerDomain("Log", 1, echo()));
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Log.enable\"}");
  std::vector<std::string> changes;
  h.core.setEnabledListener("Log", [&](bool enabled) { changes.push_back(enabled ? "on" : "off"); });
  h.settle();
  CHECK_EQ(changes, std::vector<std::string>{"on"});
  h.disconnect();
  CHECK(!h.core.isEnabled("Log"));
  CHECK_EQ(changes, (std::vector<std::string>{"on", "off"}));
  h.core.setEnabledListener("Log", {});
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Log.enable\"}");
  CHECK_EQ(changes.size(), 2u);
}

TEST(an_enabled_js_domain_stays_enabled_through_a_reload) {
  Harness h;
  const int first = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(first, "AppState", 1, echo()));
  std::vector<std::string> changes;
  h.core.setJsEnabledListener(first, "AppState", [&](bool) { changes.push_back("first"); });
  h.connect();
  h.receive("{\"id\":1,\"method\":\"AppState.enable\"}");
  h.core.runtimeDestroyed(first);
  CHECK(h.core.isEnabled("AppState"));
  h.sent();
  h.receive("{\"id\":2,\"method\":\"AppState.enable\"}"); // no domain right now, but still enabled
  CHECK_EQ(h.only(), "{\"id\":2,\"result\":{}}");

  const int second = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(second, "AppState", 1, echo()));
  h.core.setJsEnabledListener(second, "AppState", [&](bool enabled) { changes.push_back(enabled ? "on" : "off"); });
  h.settle();
  h.receive("{\"id\":3,\"method\":\"AppState.disable\"}");
  CHECK_EQ(changes, (std::vector<std::string>{"first", "on", "off"}));
}

TEST(an_older_runtime_cannot_take_a_newer_runtimes_enabled_listener) {
  Harness h;
  const int first = h.core.runtimeCreated();
  const int second = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(second, "AppState", 1, echo()));
  std::vector<std::string> changes;
  h.core.setJsEnabledListener(second, "AppState", [&](bool enabled) { changes.push_back(enabled ? "new on" : "new off"); });
  h.core.setJsEnabledListener(first, "AppState", [&](bool) { changes.push_back("old"); });
  h.core.runtimeDestroyed(first);
  h.connect();
  h.receive("{\"id\":1,\"method\":\"AppState.enable\"}");
  h.settle();
  CHECK_EQ(changes, (std::vector<std::string>{"new on"}));
}

// ---- Calls ----

TEST(calls_to_the_hub_resolve_with_its_reply) {
  Harness h;
  h.connect();
  Results results;
  h.core.call("Hub.time", "{\"who\":1}", results.completion());
  CHECK_EQ(h.only(), "{\"id\":1,\"method\":\"Hub.time\",\"params\":{\"who\":1}}");
  h.core.call("Tool.ask", std::nullopt, results.completion());
  CHECK_EQ(h.only(), "{\"id\":2,\"method\":\"Tool.ask\"}");
  h.receive("{\"id\":2,\"error\":{\"code\":\"TargetUnavailable\",\"message\":\"no tool\"}}");
  h.receive("{\"id\":1,\"result\":{\"now\":5}}");
  h.receive("{\"id\":1,\"result\":{\"now\":6}}"); // a duplicate
  h.receive("{\"id\":99,\"result\":1}");
  CHECK_EQ(results.take(), (std::vector<std::string>{"TargetUnavailable: no tool", "ok {\"now\":5}"}));
}

TEST(a_call_without_a_reply_times_out_after_ten_seconds) {
  Harness h;
  h.connect();
  Results results;
  h.core.call("Hub.time", std::nullopt, results.completion());
  h.advance(9'999ms);
  CHECK(results.take().empty());
  h.advance(1ms);
  CHECK_EQ(results.take(), std::vector<std::string>{"Timeout: Hub.time got no reply within 10 s"});
  h.receive("{\"id\":1,\"result\":true}");
  CHECK(results.take().empty());
}

TEST(a_local_call_that_is_never_answered_times_out_too) {
  Harness h;
  Responder kept;
  CHECK(h.core.registerDomain("Slow", 1, [&](const Request&, Responder respond) { kept = std::move(respond); }));
  Results results;
  h.core.call("Slow.work", std::nullopt, results.completion());
  h.advance(10s);
  CHECK(results.one().starts_with("Timeout: "));
  kept(Result::success("1"));
  h.settle();
  CHECK(results.take().empty());
}

TEST(a_remote_call_while_disconnected_fails_at_once) {
  Harness h;
  Results results;
  h.core.call("Hub.time", std::nullopt, results.completion());
  h.settle(); // the clock does not move
  CHECK_EQ(results.take(), std::vector<std::string>{"TargetUnavailable: not connected"});
  h.connect();
  CHECK(h.sent().empty()); // not queued for later
}

TEST(a_call_to_a_malformed_name_fails_at_once_and_sends_nothing) {
  Harness h;
  Results results;
  const auto check = [&] {
    for (const char* method : {"acme.lower", "Ac-me.x", "2Acme.x", ".x", "Acme.", "nodot", ""}) {
      h.core.call(method, std::nullopt, results.completion());
      h.settle(); // the clock does not move
      CHECK(results.one().starts_with("MethodNotFound: "));
    }
  };
  check();
  h.connect();
  check();
  CHECK(h.sent().empty());
}

TEST(closing_the_socket_fails_the_calls_waiting_on_it) {
  Harness h;
  h.connect();
  Results results;
  h.core.call("Hub.time", std::nullopt, results.completion());
  h.disconnect();
  CHECK_EQ(results.take(), std::vector<std::string>{"TargetUnavailable: disconnected before the reply"});
  h.connect();
  h.core.call("Hub.time", std::nullopt, results.completion());
  h.receive("{\"id\":1,\"result\":\"stale\"}"); // the id of the failed call
  CHECK(results.take().empty());
  h.receive("{\"id\":2,\"result\":\"fresh\"}");
  CHECK_EQ(results.take(), std::vector<std::string>{"ok \"fresh\""});
}

TEST(calls_within_the_device_need_no_connection) {
  Harness h;
  CHECK(h.core.registerDomain("Echo", 1, echo()));
  const int runtime = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(runtime, "AppState", 1, echo()));
  Results results;
  h.core.call("Echo.native", "1", results.completion());
  h.settle();
  h.core.call("AppState.get", "2", results.completion());
  h.settle();
  h.core.call("Device.state", std::nullopt, results.completion());
  h.settle();
  auto values = results.take();
  CHECK_EQ(values.size(), 3u);
  CHECK_EQ(values[0], "ok 1");
  CHECK_EQ(values[1], "ok 2");
  CHECK(contains(values[2], "\"connected\":false"));

  h.core.call("nodot", std::nullopt, results.completion());
  h.core.call("Echo.it", "{", results.completion());
  h.core.call("Echo.enable", std::nullopt, results.completion());
  h.core.call("Echo.it", std::nullopt, Completion{}); // nobody waits
  h.settle();
  values = results.take();
  CHECK(values[0].starts_with("MethodNotFound: "));
  CHECK(values[1].starts_with("InvalidParams: "));
  CHECK(values[2].starts_with("MethodNotFound: "));
  CHECK(!h.core.isEnabled("Echo"));
}

TEST(replies_to_requests_from_an_old_socket_are_not_sent_on_the_new_one) {
  Harness h;
  Responder kept;
  CHECK(h.core.registerDomain("Slow", 1, [&](const Request&, Responder respond) { kept = std::move(respond); }));
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Slow.work\"}");
  h.disconnect();
  h.connect();
  kept(Result::success("1"));
  CHECK(h.sent().empty());
}

TEST(a_responder_outliving_its_core_does_nothing) {
  Responder kept;
  {
    Harness h;
    CHECK(h.core.registerDomain("Slow", 1, [&](const Request&, Responder respond) { kept = std::move(respond); }));
    h.connect();
    h.receive("{\"id\":1,\"method\":\"Slow.work\"}");
  }
  kept(Result::success());
}

// ---- JS runtimes ----

namespace {

std::string created(int generation) {
  return "{\"method\":\"Target.created\",\"params\":{\"target\":\"js\",\"generation\":" + std::to_string(generation) + "}}";
}

std::string destroyed(int generation) {
  return "{\"method\":\"Target.destroyed\",\"params\":{\"target\":\"js\",\"generation\":" + std::to_string(generation) + "}}";
}

std::string addedJs(const std::string& name, int version, int generation) {
  return "{\"method\":\"Device.domainAdded\",\"params\":{\"name\":\"" + name + "\",\"version\":" + std::to_string(version) +
         ",\"target\":\"js\",\"generation\":" + std::to_string(generation) + "}}";
}

std::string removed(const std::string& name) {
  return "{\"method\":\"Device.domainRemoved\",\"params\":{\"name\":\"" + name + "\"}}";
}

} // namespace

TEST(the_hub_hears_of_runtimes_and_their_domains) {
  Harness h;
  h.connect();
  const int runtime = h.core.runtimeCreated();
  CHECK_EQ(runtime, 1);
  CHECK_EQ(h.only(), created(1));
  CHECK(h.core.registerJsDomain(runtime, "AppState", 3, echo()));
  CHECK_EQ(h.only(), addedJs("AppState", 3, 1));
  CHECK(h.core.emitFromRuntime(runtime, "Log", "entry", "{}"));
  CHECK_EQ(h.only(), "{\"method\":\"Log.entry\",\"params\":{}}");

  h.disconnect();
  const int next = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(next, "Cart", 1, echo()));
  h.open();
  auto greeting = h.sent();
  CHECK_EQ(greeting.size(), 5u);
  CHECK(contains(greeting[0], "Device.hello"));
  CHECK(contains(greeting[0], "\"domains\":[]")); // JS domains are announced after it
  greeting.erase(greeting.begin());
  CHECK_EQ(greeting, (std::vector<std::string>{created(1), addedJs("AppState", 3, 1), created(2), addedJs("Cart", 1, 2)}));
}

TEST(a_runtime_that_ends_removes_its_domains_before_it_is_destroyed) {
  Harness h;
  CHECK(h.core.registerDomain("Acme", 1, echo()));
  const int runtime = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(runtime, "AppState", 1, echo()));
  CHECK(h.core.registerJsDomain(runtime, "Cart", 1, echo()));
  h.connect();
  h.core.runtimeDestroyed(runtime);
  CHECK_EQ(h.sent(), (std::vector<std::string>{removed("AppState"), removed("Cart"), destroyed(1)}));
}

TEST(a_domain_taken_over_by_a_newer_runtime_moves) {
  Harness h;
  h.connect();
  const int first = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(first, "AppState", 1, echo()));
  CHECK(h.core.registerJsDomain(first, "Cart", 1, echo()));
  const int second = h.core.runtimeCreated();
  h.sent();
  CHECK(h.core.registerJsDomain(second, "AppState", 2, echo()));
  CHECK_EQ(h.only(), addedJs("AppState", 2, 2));
  h.core.runtimeDestroyed(first);
  CHECK_EQ(h.sent(), (std::vector<std::string>{removed("Cart"), destroyed(1)}));
  h.receive("{\"id\":1,\"method\":\"AppState.get\"}");
  CHECK_EQ(h.only(), "{\"id\":1,\"result\":null}");
}

namespace {

/** A runtime whose `AppState` handler is stuck, so that destroying it has to wait. */
struct StuckRuntime {
  Harness h;
  std::promise<void> release;
  int runtime = 0;
  std::thread destructor;
  std::vector<std::string> messages;

  StuckRuntime() {
    runtime = h.core.runtimeCreated();
    auto released = release.get_future().share();
    std::atomic<bool> entered{false};
    CHECK(h.core.registerJsDomain(runtime, "AppState", 1, [&entered, released](const Request&, Responder) {
      entered = true;
      released.wait();
    }));
    h.connect();
    h.core.transportText(h.connection, "{\"id\":1,\"method\":\"AppState.get\"}");
    await([&] { return entered.load(); });
    destructor = std::thread([this] { h.core.runtimeDestroyed(runtime); });
    // The removal is announced while the destructor still waits.
    await([&] {
      for (auto& message : h.transport->take()) messages.push_back(std::move(message));
      return !messages.empty();
    });
  }

  void finish() {
    release.set_value();
    destructor.join();
    h.settle();
  }
};

} // namespace

TEST(a_name_registered_again_while_its_runtime_ends_is_not_removed_after) {
  StuckRuntime stuck;
  const int next = stuck.h.core.runtimeCreated();
  CHECK(stuck.h.core.registerJsDomain(next, "AppState", 1, echo()));
  stuck.finish();
  for (auto& message : stuck.h.transport->take()) stuck.messages.push_back(std::move(message));
  CHECK_EQ(stuck.messages.size(), 5u);
  CHECK_EQ(stuck.messages[0], removed("AppState"));
  CHECK_EQ(stuck.messages[1], created(2));
  CHECK_EQ(stuck.messages[2], addedJs("AppState", 1, 2));
  CHECK_EQ(errorOf(stuck.messages[3]), "TargetUnavailable");
  CHECK_EQ(stuck.messages[4], destroyed(1));
}

TEST(a_socket_opened_while_a_runtime_ends_hears_nothing_of_it) {
  StuckRuntime stuck;
  stuck.h.open();
  stuck.finish();
  CHECK(contains(stuck.h.only(), "Device.hello"));
}

TEST(js_domains_cannot_take_reserved_or_native_names) {
  Harness h;
  CHECK(h.core.registerDomain("Acme", 1, echo()));
  const int runtime = h.core.runtimeCreated();
  for (const char* name : {"Device", "Target", "Hub", "Log", "Network", "ViewTree", "Screenshot", "Acme", "bad name"}) {
    CHECK(!h.core.registerJsDomain(runtime, name, 1, echo()));
  }
  CHECK(h.core.registerJsDomain(runtime, "AppState", 1, echo()));
  CHECK(!h.core.registerJsDomain(runtime, "AppState", 1, echo()));
  CHECK(!h.core.registerDomain("AppState", 1, echo()));
  CHECK(!h.core.unregisterDomain("AppState"));
  CHECK(!h.core.registerJsDomain(99, "Other", 1, echo()));
  CHECK(!h.core.registerJsDomain(0, "Other", 1, echo()));
}

TEST(a_new_runtime_takes_over_a_name_before_the_old_one_ends) {
  Harness h;
  const int first = h.core.runtimeCreated();
  const int second = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(first, "AppState", 1,
                                [](const Request&, Responder respond) { respond(Result::success("1")); }));
  CHECK(h.core.registerJsDomain(second, "AppState", 1,
                                [](const Request&, Responder respond) { respond(Result::success("2")); }));
  CHECK(!h.core.registerJsDomain(first, "AppState", 1, echo()));
  h.core.runtimeDestroyed(first);
  h.connect();
  h.receive("{\"id\":1,\"method\":\"AppState.get\"}");
  CHECK_EQ(h.only(), "{\"id\":1,\"result\":2}");
}

TEST(destroying_a_runtime_drops_its_domains_and_fails_what_waited_on_them) {
  Harness h;
  const int runtime = h.core.runtimeCreated();
  auto alive = std::make_shared<int>(0); // stands for the JS callback the handler holds
  std::weak_ptr<int> callback = alive;
  std::vector<Responder> kept;
  CHECK(h.core.registerJsDomain(runtime, "AppState", 1, [&kept, alive](const Request&, Responder respond) {
    kept.push_back(std::move(respond));
  }));
  alive.reset();
  int enabledCalls = 0;
  h.core.setJsEnabledListener(runtime, "AppState", [&](bool) { enabledCalls++; });
  h.connect();
  h.receive("{\"id\":5,\"method\":\"AppState.get\"}");
  Results results;
  h.core.call("AppState.get", std::nullopt, results.completion());
  h.settle();
  CHECK_EQ(kept.size(), 2u);

  h.core.runtimeDestroyed(runtime);
  CHECK(callback.expired());
  const auto messages = h.sent();
  CHECK_EQ(messages.size(), 3u);
  CHECK_EQ(messages[0], removed("AppState"));
  CHECK_EQ(errorOf(messages[1]), "TargetUnavailable");
  CHECK_EQ(messages[2], destroyed(1));
  CHECK_EQ(results.take(), std::vector<std::string>{"TargetUnavailable: the JS runtime was destroyed"});

  for (auto& respond : kept) respond(Result::success()); // late replies
  CHECK(h.sent().empty());
  CHECK(results.take().empty());
  h.receive("{\"id\":6,\"method\":\"AppState.get\"}");
  CHECK_EQ(errorOf(h.only()), "TargetUnavailable");
  CHECK(!h.core.emitFromRuntime(runtime, "AppState", "changed", std::nullopt));
  CHECK(!h.core.registerJsDomain(runtime, "AppState", 1, echo()));
  h.core.setJsEnabledListener(runtime, "AppState", [&](bool) { enabledCalls++; });
  h.receive("{\"id\":7,\"method\":\"AppState.enable\"}");
  CHECK_EQ(enabledCalls, 0);
  h.sent();
  h.core.runtimeDestroyed(runtime); // twice is harmless
  CHECK(h.sent().empty());
}

TEST(destroying_a_runtime_waits_for_the_handler_that_is_running) {
  Harness h;
  const int runtime = h.core.runtimeCreated();
  std::atomic<bool> entered{false};
  std::atomic<bool> left{false};
  std::promise<void> release;
  auto released = release.get_future().share();
  CHECK(h.core.registerJsDomain(runtime, "AppState", 1, [&](const Request&, Responder) {
    entered = true;
    released.wait();
    left = true;
  }));
  h.connect();
  h.core.transportText(h.connection, "{\"id\":1,\"method\":\"AppState.get\"}");
  await([&] { return entered.load(); });
  std::atomic<bool> returned{false};
  std::thread destructor([&] {
    h.core.runtimeDestroyed(runtime);
    CHECK(left.load());
    returned = true;
  });
  std::this_thread::sleep_for(50ms); // give a core that does not wait the chance to return
  CHECK(!returned.load());
  release.set_value();
  destructor.join();
}

TEST(no_js_handler_runs_after_its_runtime_is_destroyed) {
  Harness h;
  h.connect();
  for (int round = 0; round < 200; round++) {
    const int runtime = h.core.runtimeCreated();
    auto dead = std::make_shared<std::atomic<bool>>(false);
    CHECK(h.core.registerJsDomain(runtime, "AppState", 1, [dead](const Request&, Responder respond) {
      CHECK(!dead->load());
      respond(Result::success());
    }));
    std::thread socket([&] {
      for (int i = 0; i < 20; i++) h.core.transportText(h.connection, "{\"id\":1,\"method\":\"AppState.get\"}");
    });
    std::thread local([&] {
      for (int i = 0; i < 5; i++) h.core.call("AppState.get", std::nullopt, [](const Result&) {});
    });
    std::thread destructor([&] {
      h.core.runtimeDestroyed(runtime);
      dead->store(true);
    });
    socket.join();
    local.join();
    destructor.join();
    h.settle();
    h.transport->take();
  }
}

TEST(a_runtime_waits_for_a_handler_a_newer_runtime_replaced) {
  Harness h;
  const int first = h.core.runtimeCreated();
  auto alive = std::make_shared<int>(0);
  std::weak_ptr<int> callback = alive;
  CHECK(h.core.registerJsDomain(first, "AppState", 1, [alive](const Request&, Responder) {}));
  h.core.setJsEnabledListener(first, "AppState", [alive](bool) {});
  alive.reset();
  const int second = h.core.runtimeCreated();
  CHECK(h.core.registerJsDomain(second, "AppState", 1, echo()));
  h.core.setJsEnabledListener(second, "AppState", [](bool) {});
  h.core.runtimeDestroyed(first);
  CHECK(callback.expired());
}

// ---- The routing thread ----

TEST(the_platform_can_wrap_every_task_of_the_routing_thread) {
  Harness h;
  std::atomic<bool> inside{false};
  std::atomic<int> wrapped{0};
  h.core.routingThread().setTaskWrapper([&](const RoutingThread::Task& task) {
    inside = true;
    task();
    inside = false;
    wrapped++;
  });
  bool handled = false;
  CHECK(h.core.registerDomain("Acme", 1, [&](const Request&, Responder respond) {
    CHECK(inside.load());
    handled = true;
    respond(Result::success());
  }));
  h.connect();
  h.receive("{\"id\":1,\"method\":\"Acme.x\"}");
  CHECK(handled);
  CHECK(wrapped.load() > 0);
}

// ---- The link layer ----

namespace {

struct Wrapper : Transport {
  explicit Wrapper(std::shared_ptr<Transport> inner) : inner(std::move(inner)) {}
  void sendText(std::string text) override { inner->sendText("wrapped " + text.substr(0, 24)); }
  void sendBinary(std::vector<uint8_t> frame) override { inner->sendBinary(std::move(frame)); }
  void close(uint16_t code, const std::string& reason) override { inner->close(code, reason); }
  std::shared_ptr<Transport> inner;
};

struct FakeLink : LinkLayer {
  Core* core = nullptr;
  std::shared_ptr<Transport> raw;
  std::vector<std::string> log;

  std::shared_ptr<Transport> connected(uint64_t connection, std::shared_ptr<Transport> transport) override {
    log.push_back("connected " + std::to_string(connection));
    raw = transport;
    return std::make_shared<Wrapper>(std::move(transport));
  }
  void binary(uint64_t, std::vector<uint8_t> frame) override {
    CHECK(core->routingThread().isCurrent());
    log.push_back("binary " + std::to_string(frame.size()));
    raw->sendBinary(std::move(frame));
  }
  void disconnected(uint64_t connection) override {
    CHECK(core->routingThread().isCurrent());
    log.push_back("disconnected " + std::to_string(connection));
  }
};

} // namespace

TEST(the_link_layer_sees_the_socket_and_its_binary_frames) {
  Harness h;
  auto link = std::make_shared<FakeLink>();
  link->core = &h.core;
  h.core.setLinkLayer(link);
  h.open();
  CHECK_EQ(h.only(), "wrapped {\"method\":\"Device.hello\"");
  h.core.transportBinary(h.connection, {2, 0, 0, 0, 1, 9});
  h.settle();
  CHECK_EQ(h.transport->takeFrames().size(), 1u);
  h.disconnect();
  CHECK_EQ(link->log, (std::vector<std::string>{"connected 1", "binary 6", "disconnected 1"}));
}

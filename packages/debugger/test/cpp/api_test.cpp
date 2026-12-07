// cpp/api/NativeApi, behind the Swift and Kotlin APIs: replies, blobs and listeners on the real core.
#include "api/NativeApi.hpp"
#include "support.hpp"

namespace {

using namespace test;

struct Channel {
  std::string name;
  std::vector<uint8_t> bytes;
  bool ended = false;
  bool aborted = false;

  const std::string& id() const { return name; }
  void write(std::vector<uint8_t> data) { bytes = std::move(data); }
  void end() { ended = true; }
  void stop() {}
  void abort() { aborted = true; }
};

struct Link {
  std::vector<std::shared_ptr<Channel>> channels;
  size_t capacity = 1000;

  std::shared_ptr<Channel> openChannel(const Request&) {
    if (channels.size() >= capacity) return nullptr;
    channels.push_back(std::make_shared<Channel>());
    channels.back()->name = "blob-" + std::to_string(channels.size());
    return channels.back();
  }
};

struct Fixture {
  Harness h;
  Link link;
  NativeApi api{h.core, std::make_shared<ChannelBlobSink<Link>>(link)};
  std::vector<uint64_t> replies;

  Fixture() {
    h.connect();
    CHECK(api.registerDomain("Acme", [this](const std::string&, const std::string&, uint64_t reply) {
      replies.push_back(reply);
    }));
    h.sent();
  }

  uint64_t request(int id) {
    h.receive("{\"id\":" + std::to_string(id) + ",\"method\":\"Acme.get\"}");
    CHECK(replies.size() == 1);
    const uint64_t reply = replies.back();
    replies.clear();
    return reply;
  }
};

TEST(a_native_domain_gets_the_method_and_params_and_replies_later_from_another_thread_once) {
  Fixture f;
  std::string seen;
  uint64_t ticket = 0;
  CHECK(f.api.registerDomain("Other", [&](const std::string& method, const std::string& params, uint64_t reply) {
    seen = method + " " + params;
    ticket = reply;
  }));
  f.h.sent();
  f.h.receive("{\"id\":1,\"method\":\"Other.get\",\"params\":{\"a\":1}}");
  CHECK_EQ(seen, "Other.get {\"a\":1}");
  CHECK(f.h.sent().empty());
  std::thread([&] { f.api.succeed(ticket, "{\"ok\":true}"); }).join();
  CHECK_EQ(f.h.only(), "{\"id\":1,\"result\":{\"ok\":true}}");
  f.api.succeed(ticket, "{}");
  f.api.fail(ticket, "again");
  CHECK(f.h.sent().empty());
}

TEST(a_native_failure_picks_its_code_from_the_message) {
  Fixture f;
  f.api.fail(f.request(1), "InvalidParams: no key");
  CHECK_EQ(errorOf(f.h.only()), "InvalidParams");
  f.api.fail(f.request(2), "broke");
  CHECK_EQ(errorOf(f.h.only()), "Internal");
}

TEST(native_names_the_core_refuses_are_refused) {
  Fixture f;
  const NativeApi::Handler handler = [](const std::string&, const std::string&, uint64_t) {};
  CHECK(!f.api.registerDomain("Acme", handler));
  CHECK(!f.api.registerDomain("Log", handler));
  CHECK(!f.api.registerDomain("lower", handler));
  CHECK(!f.api.registerDomain("Empty", {}));
  CHECK(!f.api.unregisterDomain("Never"));
  CHECK(f.api.unregisterDomain("Acme"));
  f.h.sent();
  f.h.receive("{\"id\":1,\"method\":\"Acme.get\"}");
  CHECK(f.replies.empty());
}

TEST(native_events_and_the_enabled_listener_follow_the_tools) {
  Fixture f;
  std::vector<std::string> heard;
  f.api.setEnabledListener("Acme", [&](bool enabled) { heard.push_back(enabled ? "on" : "off"); });
  CHECK(!f.api.isEnabled("Acme"));
  f.h.receive("{\"id\":1,\"method\":\"Acme.enable\"}");
  CHECK(f.api.isEnabled("Acme"));
  f.h.sent();
  f.api.emit("Acme", "tick", std::string("{\"seq\":1}"));
  CHECK_EQ(f.h.only(), "{\"method\":\"Acme.tick\",\"params\":{\"seq\":1}}");
  f.h.receive("{\"id\":2,\"method\":\"Acme.disable\"}");
  CHECK_EQ(heard, (std::vector<std::string>{"on", "off"}));
  f.api.setEnabledListener("Acme", {});
  f.h.receive("{\"id\":3,\"method\":\"Acme.enable\"}");
  CHECK_EQ(heard, (std::vector<std::string>{"on", "off"}));
}

TEST(native_blobs_go_on_channels_the_reply_names) {
  Fixture f;
  const uint64_t reply = f.request(1);
  CHECK_EQ(f.api.addBlob(reply, {1, 2}), 0);
  CHECK_EQ(f.api.addBlob(reply, {3}), 1);
  CHECK(f.link.channels.empty()); // opened only for a reply that succeeds
  f.api.succeed(reply, "{\"channel\":0}");
  CHECK_EQ(f.h.only(), "{\"id\":1,\"result\":{\"channel\":0},\"channels\":[\"blob-1\",\"blob-2\"]}");
  CHECK(f.link.channels[0]->bytes == (std::vector<uint8_t>{1, 2}));
  CHECK(f.link.channels[1]->bytes == (std::vector<uint8_t>{3}));
  CHECK(f.link.channels[0]->ended && !f.link.channels[0]->aborted);
  CHECK_EQ(f.api.addBlob(reply, {4}), -1);
}

TEST(native_blobs_of_a_failed_or_unsendable_reply_leave_no_channel_open) {
  Fixture f;
  uint64_t reply = f.request(1);
  f.api.addBlob(reply, {1});
  f.api.fail(reply, "broke");
  CHECK_EQ(errorOf(f.h.only()), "Internal");
  reply = f.request(2);
  f.api.addBlob(reply, {1});
  f.api.succeed(reply, "not json");
  CHECK_EQ(errorOf(f.h.only()), "Internal");
  reply = f.request(3);
  f.api.addBlob(reply, {1});
  f.api.succeed(reply, "\"" + std::string(kMaxMessageBytes, 'a') + "\"");
  CHECK_EQ(errorOf(f.h.only()), "Internal");
  CHECK(f.link.channels.empty());
  f.link.capacity = 1;
  reply = f.request(4);
  f.api.addBlob(reply, {1});
  f.api.addBlob(reply, {2});
  f.api.succeed(reply, "{}");
  CHECK_EQ(errorOf(f.h.only()), "Internal");
  CHECK(f.link.channels[0]->aborted && f.link.channels[0]->bytes.empty());
}

TEST(a_native_reply_takes_at_most_64_blobs) {
  Fixture f;
  const uint64_t reply = f.request(1);
  for (int i = 0; i < 64; i++) CHECK_EQ(f.api.addBlob(reply, {}), i);
  CHECK_EQ(f.api.addBlob(reply, {}), -1);
}

} // namespace

// The link under the core: channels for native domains, the acknowledgement signal, the timers and
// the threads. The hub's side is a wire::Link in gateway mode.
#include "link_support.hpp"

#include "session/JsSession.hpp"

#include <future>

using namespace test;
using namespace std::chrono_literals;
using Kind = wire::Outbound::Kind;

namespace {

constexpr size_t MiB = 1024 * 1024;

std::vector<uint8_t> pattern(size_t length, uint32_t seed) {
  std::vector<uint8_t> bytes(length);
  for (size_t i = 0; i < length; i++) bytes[i] = static_cast<uint8_t>(i * 31 + (i >> 11) + seed);
  return bytes;
}

/** Everything read from one channel by the hub's side. */
struct Download {
  std::shared_ptr<wire::Stream> stream;
  std::vector<uint8_t> bytes;
  bool done = false;
  std::optional<ChannelError> error;
};

void readAll(const std::shared_ptr<Download>& download) {
  download->stream->read([download](ChannelRead read) {
    if (read.error || read.end) {
      download->done = true;
      download->error = read.error;
      download->stream->end({});
      return;
    }
    download->bytes.insert(download->bytes.end(), read.bytes.begin(), read.bytes.end());
    readAll(download);
  });
}

struct LinkHarness {
  FakeClock clock;
  std::mutex logMutex;
  std::vector<std::string> logs;
  Core core;
  std::shared_ptr<DeviceLink> link;
  std::shared_ptr<WireSocket> socket;
  uint64_t connection = 0;
  std::atomic<int> ids{0};
  /** The bytes of the greeting: pings count every byte since the socket opened. */
  size_t greetingBytes = 0;

  LinkHarness()
      : core(Core::Options{clock.function(), [this](const std::string& line) {
                             std::lock_guard lock(logMutex);
                             logs.push_back(line);
                           }}) {
    core.setIdentity(identity());
    DeviceLink::Options options;
    options.generateId = [this] { return "d" + std::to_string(++ids); };
    link = installDeviceLink(core, std::move(options));
  }

  void settle() { core.routingThread().waitIdle(); }

  /** Opens a socket and takes the greeting off it. */
  void connect(bool pingCarriesPayload = true) {
    socket = std::make_shared<WireSocket>(pingCarriesPayload);
    connection = core.transportOpened(socket, "ws://localhost:9230/device");
    CHECK(connection != 0);
    settle();
    const auto greeting = socket->take();
    CHECK_EQ(greeting.size(), 2u); // hello, and the ping that measures it
    CHECK(contains(greeting[0].text, "Device.hello"));
    CHECK(greeting[1].kind == Kind::Ping);
    greetingBytes = greeting[0].text.size();
    pong(greeting[1].text);
  }

  void pong(const std::optional<std::string>& payload) {
    core.transportPong(connection, payload);
    settle();
  }

  void receive(const std::string& text) {
    core.transportText(connection, text);
    settle();
  }

  std::vector<wire::Outbound> sent() {
    settle();
    return socket->take();
  }

  void advance(std::chrono::milliseconds by) {
    clock.advance(by);
    core.routingThread().wake();
    settle();
  }

  /** What was sent must be pings; answers them, as the hub's WebSocket would. */
  void answerPings() {
    for (const auto& message : sent()) {
      CHECK(message.kind == Kind::Ping);
      pong(message.text);
    }
  }

  bool logged(const std::string& part) {
    std::lock_guard lock(logMutex);
    return std::any_of(logs.begin(), logs.end(), [&](const std::string& line) { return contains(line, part); });
  }
};

/** The hub: answers pings, accepts what the replies name and reads it. */
struct Hub {
  PureLink pure{"h", false};
  LinkHarness& device;
  bool reading = true;
  /** Everything the device sent, pings aside. */
  std::vector<wire::Outbound> log;
  std::vector<std::string> replies;
  std::map<std::string, std::shared_ptr<Download>> downloads;

  explicit Hub(LinkHarness& device) : device(device) {}

  void handle(wire::Outbound message) {
    if (message.kind == Kind::Ping) {
      device.core.transportPong(device.connection, message.text);
      return;
    }
    if (message.kind == Kind::Binary) {
      pure.receive(message.bytes);
    } else {
      const auto parsed = json::parseMessage(message.text);
      CHECK(parsed.has_value());
      replies.push_back(message.text);
      for (const std::string& id : parsed->channels) {
        auto stream = pure.link->accept(id);
        CHECK(stream != nullptr); // OPEN came before the message that names the channel
        auto download = std::make_shared<Download>();
        download->stream = stream;
        downloads[id] = download;
        if (reading) readAll(download);
      }
    }
    log.push_back(std::move(message));
  }

  /** Sends what the hub's link has to send. */
  bool flush() {
    const auto out = pure.run();
    for (const auto& message : out) {
      if (message.kind == Kind::Binary) device.core.transportBinary(device.connection, message.bytes);
      if (message.kind == Kind::Text) device.core.transportText(device.connection, message.text);
      if (message.kind == Kind::Ping) pure.link->pong(message.text);
    }
    return !out.empty();
  }

  /** Carries messages both ways until nothing moves. */
  void exchange() {
    while (true) {
      device.settle();
      auto messages = device.socket->take();
      for (auto& message : messages) handle(std::move(message));
      if (!flush() && messages.empty()) return;
    }
  }

  size_t dataBytes() const {
    size_t total = 0;
    for (const auto& message : log) {
      if (message.kind == Kind::Binary && message.bytes[0] == 2) total += message.bytes.size() - wire::kHeaderBytes;
    }
    return total;
  }
};

/** A domain that keeps the requests it gets, for the test to serve. */
struct Held {
  std::mutex mutex;
  std::condition_variable arrived;
  std::deque<std::pair<Request, Responder>> requests;

  void serve(Core& core, const std::string& name) {
    CHECK(core.registerDomain(name, 1, [this](const Request& request, Responder respond) {
      std::lock_guard lock(mutex);
      requests.emplace_back(request, std::move(respond));
      arrived.notify_all();
    }));
  }

  std::pair<Request, Responder> take() {
    std::unique_lock lock(mutex);
    CHECK(arrived.wait_for(lock, 20s, [this] { return !requests.empty(); }));
    auto first = std::move(requests.front());
    requests.pop_front();
    return first;
  }
};

/** What a channel's callbacks said, in order. */
struct Said {
  std::mutex mutex;
  std::vector<std::string> values;

  Channel::Done done(const std::string& name) {
    return [this, name](std::optional<ChannelError> error) {
      std::lock_guard lock(mutex);
      values.push_back(name + " " + (error ? std::string(channelErrorName(*error)) : "ok"));
    };
  }
  Channel::ReadDone read(const std::string& name) {
    return [this, name](ChannelRead result) {
      std::lock_guard lock(mutex);
      values.push_back(name + " " +
                       (result.error ? std::string(channelErrorName(*result.error))
                                     : result.end ? "end" : "data " + std::to_string(result.bytes.size())));
    };
  }
  std::vector<std::string> take() {
    std::lock_guard lock(mutex);
    return std::exchange(values, {});
  }
};

} // namespace

TEST(a_native_domain_replies_with_a_channel) {
  LinkHarness h;
  const auto blob = pattern(10 * MiB, 1);
  CHECK(h.core.registerDomain("AcmeHeap", 1, [&](const Request& request, Responder respond) {
    const auto id = h.core.sendBlob(request, blob);
    CHECK(id.has_value());
    respond(Result::success(R"({"snapshot":{"channel":0}})", {*id}));
  }));
  h.connect();
  Hub hub(h);
  hub.reading = false;
  h.receive(R"({"id":7,"method":"AcmeHeap.snapshot"})");
  hub.exchange();

  // OPEN, then the JSON that names the channel, then STOP (a blob is never read back), then DATA up
  // to the window and no further.
  CHECK(hub.log.size() > 3);
  CHECK_EQ(describeFrame(hub.log[0].bytes), std::string("bin 01000000016431")); // OPEN 1 "d1"
  CHECK_EQ(hub.log[1].text, std::string(R"({"id":7,"result":{"snapshot":{"channel":0}},"channels":["d1"]})"));
  CHECK_EQ(describeFrame(hub.log[2].bytes), std::string("bin 0400000001")); // STOP 1
  CHECK_EQ(hub.log.size(), 3u + 64u);
  for (size_t i = 3; i < hub.log.size(); i++) CHECK_EQ(int(hub.log[i].bytes[0]), 2);
  CHECK_EQ(hub.dataBytes(), 4 * MiB);

  // Reading gives credit, and the rest follows, then END.
  readAll(hub.downloads["d1"]);
  hub.exchange();
  CHECK_EQ(hub.dataBytes(), 10 * MiB);
  CHECK_EQ(toHex(hub.log.back().bytes.data(), hub.log.back().bytes.size()), std::string("0300000001"));
  CHECK(hub.downloads["d1"]->done);
  CHECK(!hub.downloads["d1"]->error);
  CHECK(hub.downloads["d1"]->bytes == blob);
  CHECK_EQ(h.link->unsentBytes(h.connection), 0u);
  CHECK(hub.pure.warnings.empty());
}

// A handler on another thread: the routing thread writes what it has before the reply is made. The
// hub must still find the channel when the reply names it.
TEST(a_blob_whose_reply_comes_later_is_still_there_to_accept) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeLate");
  h.connect();
  Hub hub(h);
  for (const size_t size : {size_t{0}, size_t{100}, size_t{1 * MiB}}) {
    h.receive(R"({"id":1,"method":"AcmeLate.a"})");
    const auto [request, respond] = held.take();
    const auto blob = pattern(size, 3);
    const auto id = h.core.sendBlob(request, blob);
    CHECK(id.has_value());
    hub.exchange(); // OPEN, the data and END are all gone before the reply
    respond(Result::success("{}", {*id}));
    hub.exchange();
    CHECK(hub.downloads[*id]->done);
    CHECK(!hub.downloads[*id]->error);
    CHECK(hub.downloads[*id]->bytes == blob);
  }
  CHECK(hub.pure.warnings.empty());
}

// The hub accepts each blob and neither reads nor ends it: the slot must free anyway (§5.5).
TEST(blob_slots_free_without_the_reader_ending_its_direction) {
  LinkHarness h;
  CHECK(h.core.registerDomain("AcmeShot", 1, [&](const Request& request, Responder respond) {
    const auto id = h.core.sendBlob(request, pattern(100, 4));
    if (!id) return respond(Result::failure(ErrorCode::Internal, "no channel"));
    respond(Result::success("{}", {*id}));
  }));
  h.connect();
  Hub hub(h);
  hub.reading = false;
  for (int i = 1; i <= 150; i++) {
    h.receive("{\"id\":" + std::to_string(i) + ",\"method\":\"AcmeShot.a\"}");
    hub.exchange();
  }
  CHECK_EQ(hub.replies.size(), 1u + 150u - 1u); // the greeting was taken by `connect`
  CHECK_EQ(hub.downloads.size(), 150u);
  CHECK_EQ(hub.pure.link->openChannels(), 0u);
  CHECK(hub.pure.warnings.empty());
}

TEST(a_stop_waits_for_the_message_that_names_its_channel) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeStop");
  h.connect();
  h.receive(R"({"id":1,"method":"AcmeStop.a"})");
  const auto [request, respond] = held.take();
  const auto first = h.core.openChannel(request);
  const auto second = h.core.openChannel(request);
  Said said;
  first->read(said.read("read"));
  first->stop();
  const auto frames = [&] {
    std::vector<std::string> out;
    for (const auto& message : h.sent()) {
      if (message.kind == Kind::Text) out.push_back("text");
      if (message.kind == Kind::Binary) out.push_back(toHex(message.bytes.data(), 5));
    }
    return out;
  };
  CHECK_EQ(frames(), (std::vector<std::string>{"0100000001", "0100000003"})); // the two OPENs
  CHECK_EQ(said.take(), std::vector<std::string>{"read end"});              // this side stopped at once
  h.core.emit("AcmeStop", "progress", std::string("\"d1\""));               // names no channel
  CHECK_EQ(frames(), std::vector<std::string>{"text"});
  respond(Result::success("{}", {first->id(), second->id()}));
  CHECK_EQ(frames(), (std::vector<std::string>{"text", "0400000001"}));
  second->stop(); // already named
  CHECK_EQ(frames(), std::vector<std::string>{"0400000003"});
}

TEST(js_send_blob_goes_out_on_the_link) {
  LinkHarness h;
  h.connect();
  Hub hub(h);
  hub.reading = false; // no end from the reader while the blobs go out, so only STOP frees their slots
  std::deque<std::function<void()>> js;
  std::mutex jsMutex;
  JsSession session(h.core, makeBlobSink(h.core));
  session.registerDomain("AcmeJs", JsHandler{[&](std::function<void()> task) {
                                               std::lock_guard lock(jsMutex);
                                               js.push_back(std::move(task));
                                               return true;
                                             },
                                             [&](const std::string&, const std::string&) {
                                               const auto blob = pattern(200'000, 8);
                                               session.sendBlob(blob.data(), blob.size());
                                               return std::string(R"({"body":{"channel":0}})");
                                             }});
  for (int i = 1; i <= 70; i++) {
    h.receive("{\"id\":" + std::to_string(i) + ",\"method\":\"AcmeJs.blob\"}");
    std::function<void()> task;
    {
      std::lock_guard lock(jsMutex);
      CHECK_EQ(js.size(), 1u);
      task = std::move(js.front());
      js.pop_front();
    }
    task();
    hub.exchange();
  }
  CHECK_EQ(hub.downloads.size(), 70u);
  for (const auto& [id, download] : hub.downloads) readAll(download);
  hub.exchange();
  for (const auto& [id, download] : hub.downloads) {
    CHECK(download->done && !download->error);
    CHECK(download->bytes == pattern(200'000, 8));
  }
}

TEST(a_socket_that_cannot_ping_is_logged_once_per_connection) {
  LinkHarness h;
  const auto reports = [&] {
    std::lock_guard lock(h.logMutex);
    return std::count_if(h.logs.begin(), h.logs.end(), [](const std::string& line) {
      return contains(line, "does not implement sendPing") && contains(line, "bulk data will stop");
    });
  };
  h.connect(); // a socket that pings
  h.receive(R"({"id":1,"method":"Device.state"})");
  CHECK_EQ(reports(), 0);

  for (int socket = 1; socket <= 2; socket++) {
    const auto silent = std::make_shared<FakeTransport>(); // keeps Transport's own sendPing
    const uint64_t connection = h.core.transportOpened(silent, "ws://localhost:9230/device");
    h.settle();
    CHECK_EQ(reports(), socket); // with the greeting, the first thing to be acknowledged
    // The link asks again for every pong it cannot place.
    for (int i = 0; i < 3; i++) {
      h.core.transportPong(connection, std::string("hb"));
      h.core.transportText(connection, R"({"id":1,"method":"Device.state"})");
    }
    h.settle();
    CHECK_EQ(reports(), socket);
  }
}

TEST(a_handler_writes_with_backpressure) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeStream");
  h.connect();
  Hub hub(h);
  h.receive(R"({"id":1,"method":"AcmeStream.start"})");
  auto [request, respond] = held.take();
  const std::shared_ptr<Channel> channel = h.core.openChannel(request);
  CHECK(channel != nullptr);
  CHECK_EQ(channel->credit(), 4 * MiB);
  respond(Result::success("{}", {channel->id()}));

  const auto whole = pattern(9 * MiB, 2);
  std::atomic<size_t> offset{0};
  std::atomic<bool> ended{false};
  // Each chunk is written once the one before it is in the window.
  std::function<void()> next = [&] {
    if (offset == whole.size()) {
      channel->end([&](std::optional<ChannelError> error) { ended = !error; });
      return;
    }
    const size_t from = offset;
    const size_t length = std::min<size_t>(300'000, whole.size() - from);
    offset = from + length;
    channel->write({whole.begin() + from, whole.begin() + from + length},
                   [&](std::optional<ChannelError> error) {
                     CHECK(!error);
                     next();
                   });
  };
  next();
  hub.exchange();
  CHECK(ended);
  CHECK(hub.downloads[channel->id()]->bytes == whole);
}

TEST(a_channel_the_tool_opened_is_accepted_and_read) {
  LinkHarness h;
  std::vector<uint8_t> received;
  std::shared_ptr<Channel> incoming;
  std::function<void(Responder)> readMore = [&](Responder respond) {
    incoming->read([&, respond](ChannelRead read) {
      CHECK(!read.error);
      if (read.end) {
        incoming->end();
        return respond(Result::success("{\"length\":" + std::to_string(received.size()) + "}"));
      }
      received.insert(received.end(), read.bytes.begin(), read.bytes.end());
      readMore(respond);
    });
  };
  CHECK(h.core.registerDomain("AcmeUpload", 1, [&](const Request& request, Responder respond) {
    CHECK_EQ(request.channels, std::vector<std::string>{"h1"});
    incoming = h.core.acceptChannel(request, "h1");
    CHECK(incoming != nullptr);
    CHECK(h.core.acceptChannel(request, "h1") == nullptr);
    CHECK(h.core.acceptChannel(request, "nope") == nullptr);
    readMore(std::move(respond));
  }));
  h.connect();
  Hub hub(h);
  const auto upload = pattern(9 * MiB, 3);
  auto stream = hub.pure.link->tryOpen();
  stream->write(upload, {});
  stream->end({});
  hub.pure.link->text(R"({"id":1,"method":"AcmeUpload.put","channels":["h1"]})");
  hub.exchange();
  CHECK(received == upload);
  CHECK_EQ(hub.replies, std::vector<std::string>{R"({"id":1,"result":{"length":9437184}})"});
  CHECK_EQ(hub.pure.link->openChannels(), 0u);
}

TEST(channels_belong_to_a_request_from_the_current_socket) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeHeld");

  // A call from this device has no wire to put a channel on.
  Results results;
  h.core.call("AcmeHeld.local", std::nullopt, results.completion());
  const auto [local, answerLocal] = held.take();
  CHECK(h.core.openChannel(local) == nullptr);
  CHECK(!h.core.sendBlob(local, pattern(10, 0)).has_value());

  h.connect();
  h.receive(R"({"id":1,"method":"AcmeHeld.a"})");
  const auto [old, answerOld] = held.take();
  CHECK(h.core.openChannel(local) == nullptr);
  CHECK(h.core.openChannel(old) != nullptr);

  h.connect(); // replaced
  CHECK(h.core.openChannel(old) == nullptr);
  CHECK(!h.core.sendBlob(old, pattern(10, 0)).has_value());
  CHECK(h.core.acceptChannel(old, "x") == nullptr);

  // And a core without a link has no channels.
  Harness plain;
  Held other;
  other.serve(plain.core, "AcmeHeld");
  plain.connect();
  plain.receive(R"({"id":1,"method":"AcmeHeld.a"})");
  const auto [request, respond] = other.take();
  CHECK(plain.core.openChannel(request) == nullptr);
}

TEST(a_device_has_at_most_64_channels_open) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeMany");
  h.connect();
  Hub hub(h);
  h.receive(R"({"id":1,"method":"AcmeMany.a"})");
  const auto [request, respond] = held.take();
  std::vector<std::string> ids;
  for (int i = 0; i < 64; i++) {
    const auto id = h.core.sendBlob(request, pattern(100, i));
    CHECK(id.has_value());
    ids.push_back(*id);
  }
  CHECK(h.core.openChannel(request) == nullptr);
  CHECK(!h.core.sendBlob(request, pattern(1, 0)).has_value());
  respond(Result::success("{}", ids));
  hub.exchange(); // the hub reads each one and ends its side, which frees the slots
  CHECK(h.core.openChannel(request) != nullptr);
}

TEST(a_lost_socket_fails_its_channels_and_the_next_one_starts_clean) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeDrop");
  h.connect();
  h.receive(R"({"id":1,"method":"AcmeDrop.a"})");
  const auto [request, respond] = held.take();
  const auto channel = h.core.openChannel(request);
  Said said;
  channel->write(pattern(10 * MiB, 0), said.done("write"));
  channel->whenCredit(said.done("credit"));
  channel->read(said.read("read"));
  h.settle();
  CHECK(said.take().empty());

  h.core.transportClosed(h.connection);
  h.settle();
  CHECK_EQ(said.take(), (std::vector<std::string>{"write closed", "credit closed", "read closed"}));
  channel->write(pattern(1, 0), said.done("write"));
  channel->end(said.done("end"));
  channel->read(said.read("read"));
  channel->abort();
  h.settle();
  CHECK_EQ(said.take(), (std::vector<std::string>{"write closed", "end closed", "read closed"}));
  CHECK_EQ(channel->credit(), 0u);

  h.connect();
  h.receive(R"({"id":1,"method":"AcmeDrop.a"})");
  const auto [again, respondAgain] = held.take();
  const auto fresh = h.core.openChannel(again);
  const auto sent = h.sent();
  CHECK_EQ(sent.size(), 2u);
  CHECK_EQ(int(sent[0].bytes[0]), 1);
  CHECK_EQ(wire::getU32(sent[0].bytes.data() + 1), 1u); // numbered from 1 again
}

TEST(replacing_a_socket_fails_the_old_one_s_channels) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeDrop");
  h.connect();
  h.receive(R"({"id":1,"method":"AcmeDrop.a"})");
  const auto [request, respond] = held.take();
  const auto channel = h.core.openChannel(request);
  Said said;
  channel->read(said.read("read"));
  h.connect();
  h.settle();
  CHECK_EQ(said.take(), std::vector<std::string>{"read closed"});
}

TEST(the_accept_and_stall_timers_run_on_the_core_s_clock) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeSlow");
  h.connect();
  Hub hub(h);
  hub.reading = false;

  // A channel from the hub that no handler accepts.
  auto unwanted = hub.pure.link->tryOpen();
  hub.exchange();
  h.advance(29'999ms);
  h.answerPings(); // the heartbeat's, and nothing else
  h.advance(1ms);
  hub.exchange();
  CHECK_EQ(toHex(hub.log.back().bytes.data(), hub.log.back().bytes.size()), std::string("060000000203"));

  // A writer the hub never reads. The first timer is gone by now; this one is armed anew.
  h.receive(R"({"id":1,"method":"AcmeSlow.a"})");
  const auto [request, respond] = held.take();
  const auto channel = h.core.openChannel(request);
  Said said;
  channel->write(pattern(5 * MiB, 0), said.done("write"));
  respond(Result::success("{}", {channel->id()}));
  hub.exchange();
  h.advance(59'999ms);
  CHECK(said.take().empty());
  h.advance(1ms);
  hub.exchange();
  CHECK_EQ(said.take(), std::vector<std::string>{"write stalled"});
  CHECK_EQ(toHex(hub.log.back().bytes.data(), hub.log.back().bytes.size()), std::string("060000000102"));
}

TEST(unsent_is_what_the_peer_has_not_acknowledged) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeAck");
  h.connect();
  h.receive(R"({"id":1,"method":"AcmeAck.a"})");
  const auto [request, respond] = held.take();
  h.core.sendBlob(request, pattern(1 * MiB, 0));
  // OPEN, a ping for it, then bulk up to the mark.
  const auto first = h.sent();
  CHECK_EQ(first.size(), 2u + 4u);
  CHECK(first[1].kind == Kind::Ping);
  const size_t open = first[0].bytes.size();
  CHECK_EQ(first[1].text, std::to_string(h.greetingBytes + open));
  CHECK_EQ(h.link->unsentBytes(h.connection), open + 4 * 65'541);

  // A pong for something else asks again, with everything sent by now.
  h.pong("hb");
  const auto asked = h.sent();
  CHECK_EQ(asked.size(), 1u);
  CHECK_EQ(asked[0].text, std::to_string(h.greetingBytes + open + 4 * 65'541));

  h.pong(asked[0].text);
  CHECK_EQ(h.sent().size(), 4u + 1u);
}

TEST(a_ping_without_a_payload_records_the_count_when_it_goes_out) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeAck");
  h.connect(false);
  h.receive(R"({"id":1,"method":"AcmeAck.a"})");
  const auto [request, respond] = held.take();
  h.core.sendBlob(request, pattern(1 * MiB, 0));
  const auto first = h.sent();
  CHECK_EQ(first.size(), 2u + 4u);

  // The ping went out after OPEN, so its pong acknowledges OPEN and not the data behind it: four
  // DATA are still over the mark, and nothing but the next ping goes out.
  h.pong(std::nullopt);
  const auto second = h.sent();
  CHECK_EQ(second.size(), 1u);
  CHECK(second[0].kind == Kind::Ping);
  CHECK_EQ(h.link->unsentBytes(h.connection), 4 * 65'541);

  // That ping went out after all four, so its pong lets the next four through, with a ping.
  h.pong(std::nullopt);
  CHECK_EQ(h.sent().size(), 4u + 1u);
  CHECK_EQ(h.link->unsentBytes(h.connection), 4 * 65'541);
}

TEST(a_blob_from_a_js_handler_outlives_its_runtime) {
  LinkHarness h;
  h.connect();
  Hub hub(h);
  hub.reading = false;
  const int generation = h.core.runtimeCreated();
  const auto blob = pattern(6 * MiB, 9);
  CHECK(h.core.registerJsDomain(generation, "AcmeJs", 1, [&](const Request& request, Responder respond) {
    const auto id = h.core.sendBlob(request, blob);
    respond(Result::success(R"({"body":{"channel":0}})", {*id}));
  }));
  h.receive(R"({"id":1,"method":"AcmeJs.blob"})");
  hub.exchange();
  h.core.runtimeDestroyed(generation);
  hub.exchange();
  CHECK_EQ(hub.downloads.size(), 1u);
  readAll(hub.downloads.begin()->second);
  hub.exchange();
  CHECK(hub.downloads.begin()->second->bytes == blob);
}

TEST(a_peer_that_breaks_a_rule_is_logged_and_a_throwing_callback_is_caught) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeBad");
  h.connect();
  h.core.transportBinary(h.connection, {1, 2});
  h.settle();
  CHECK(h.logged("link: dropped a message from the peer: a message too short to read"));
  h.receive(R"({"id":1,"method":"AcmeBad.a"})");
  const auto [request, respond] = held.take();
  const auto channel = h.core.openChannel(request);
  channel->write(pattern(1, 0), [](std::optional<ChannelError>) { throw std::runtime_error("boom"); });
  h.settle();
  CHECK(h.logged("a channel callback threw: boom"));
}

TEST(a_channel_can_outlive_the_core) {
  std::shared_ptr<Channel> channel;
  std::shared_ptr<DeviceLink> link;
  Said said;
  {
    LinkHarness h;
    Held held;
    held.serve(h.core, "AcmeLast");
    h.connect();
    h.receive(R"({"id":1,"method":"AcmeLast.a"})");
    const auto [request, respond] = held.take();
    channel = h.core.openChannel(request);
    link = h.link;
    channel->read(said.read("read"));
    h.settle();
  }
  channel->write(pattern(1, 0), said.done("write"));
  channel->read(said.read("read"));
  channel->end(said.done("end"));
  channel->abort();
  channel->stop();
  CHECK_EQ(channel->credit(), 0u);
  CHECK(said.take().empty()); // callbacks are dropped, not run

  // Nor kept: the link would hold what they captured for as long as it lives.
  auto captured = std::make_shared<int>(0);
  const std::weak_ptr<int> held = captured;
  for (int i = 0; i < 3; i++) {
    channel->write(pattern(1, 0), [captured](std::optional<ChannelError>) {});
    channel->whenCredit([captured](std::optional<ChannelError>) {});
    channel->end([captured](std::optional<ChannelError>) {});
    channel->read([captured](ChannelRead) {});
  }
  captured.reset();
  CHECK(held.expired());
}

// ---- Threads ----

// The routing thread, a platform thread delivering frames and pongs, and handler threads writing
// to channels, all at once. TSan is what this is for.
TEST(handler_threads_write_while_the_platform_delivers) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeBusy");
  h.connect();
  constexpr int kWriters = 4;
  constexpr int kEach = 24; // 96 channels over 64 slots

  std::atomic<bool> stop{false};
  std::atomic<int> intact{0};
  std::map<std::string, std::vector<uint8_t>> expected;
  std::mutex expectedMutex;

  std::thread platform([&] {
    Hub hub(h);
    while (!stop) {
      auto messages = h.socket->take();
      for (auto& message : messages) hub.handle(std::move(message));
      hub.log.clear();
      hub.flush();
      for (auto it = hub.downloads.begin(); it != hub.downloads.end();) {
        if (!it->second->done) {
          ++it;
          continue;
        }
        std::lock_guard lock(expectedMutex);
        CHECK(!it->second->error);
        CHECK(it->second->bytes == expected[it->first]);
        intact++;
        it = hub.downloads.erase(it);
      }
      if (messages.empty()) std::this_thread::yield();
    }
    CHECK(hub.pure.warnings.empty());
  });

  std::vector<std::thread> writers;
  for (int writer = 0; writer < kWriters; writer++) {
    writers.emplace_back([&, writer] {
      for (int i = 0; i < kEach; i++) {
        h.core.transportText(h.connection, "{\"id\":" + std::to_string(writer * kEach + i + 1) +
                                               ",\"method\":\"AcmeBusy.go\"}");
        auto [request, respond] = held.take();
        std::shared_ptr<Channel> channel;
        await([&] { return (channel = h.core.openChannel(request)) != nullptr; });
        const size_t total = i == 0 ? 5 * MiB : 50'000 + 1'000 * static_cast<size_t>(i);
        const auto bytes = pattern(total, writer * 100 + i);
        {
          std::lock_guard lock(expectedMutex);
          expected[channel->id()] = bytes;
        }
        respond(Result::success("{}", {channel->id()}));
        for (size_t offset = 0; offset < total; offset += 100'000) {
          std::promise<std::optional<ChannelError>> written;
          channel->write({bytes.begin() + offset, bytes.begin() + std::min(total, offset + 100'000)},
                         [&written](std::optional<ChannelError> error) { written.set_value(error); });
          CHECK(!written.get_future().get());
          (void)channel->credit();
          h.core.emit("AcmeBusy", "progress", std::nullopt);
        }
        channel->end();
      }
    });
  }
  for (auto& writer : writers) writer.join();
  await([&] { return intact == kWriters * kEach; });
  stop = true;
  platform.join();
}

TEST(sockets_come_and_go_while_threads_write) {
  LinkHarness h;
  Held held;
  held.serve(h.core, "AcmeChurn");
  std::atomic<bool> stop{false};
  std::atomic<int> opened{0};
  h.connect();

  std::thread platform([&] {
    for (int round = 0; round < 40; round++) {
      const auto socket = std::make_shared<WireSocket>();
      const uint64_t connection = h.core.transportOpened(socket, "ws://localhost:9230/device");
      h.core.transportText(connection, R"({"id":1,"method":"AcmeChurn.go"})");
      for (int i = 0; i < 20; i++) {
        for (const auto& message : socket->take()) {
          if (message.kind == Kind::Ping) h.core.transportPong(connection, message.text);
        }
        h.core.transportBinary(connection, wire::encodeCredit(1, 1));
        std::this_thread::sleep_for(100us);
      }
      h.core.transportClosed(connection);
    }
    stop = true;
  });

  std::vector<std::thread> writers;
  for (int writer = 0; writer < 4; writer++) {
    writers.emplace_back([&] {
      std::shared_ptr<Channel> channel;
      Request request;
      while (!stop) {
        {
          std::lock_guard lock(held.mutex);
          if (!held.requests.empty()) request = held.requests.back().first;
        }
        channel = h.core.openChannel(request);
        if (!channel) {
          std::this_thread::yield();
          continue;
        }
        opened++;
        channel->write(pattern(200'000, 1), [](std::optional<ChannelError>) {});
        channel->read([](ChannelRead) {});
        channel->end();
        if (channel->credit() == 12345) channel->abort();
      }
    });
  }
  platform.join();
  for (auto& writer : writers) writer.join();
  CHECK(opened > 0);

  // After all that, a new socket still carries a blob.
  held.requests.clear();
  h.connect();
  Hub hub(h);
  h.receive(R"({"id":2,"method":"AcmeChurn.go"})");
  const auto [request, respond] = held.take();
  const auto blob = pattern(1 * MiB, 5);
  const auto id = h.core.sendBlob(request, blob);
  CHECK(id.has_value());
  respond(Result::success("{}", {*id}));
  hub.exchange();
  CHECK(hub.downloads[*id]->bytes == blob);
}

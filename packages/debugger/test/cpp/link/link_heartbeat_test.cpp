// The device's heartbeat (SPEC §5.1, §6.2): pings on a fake socket, driven by a fake clock, and how
// they mix with the acknowledgement pings of §5.4.
#include "link_support.hpp"

using namespace test;
using namespace std::chrono_literals;
using Kind = wire::Outbound::Kind;

namespace {

/** A core and link on a socket whose pings the test answers, or not. */
struct Beating {
  FakeClock clock;
  Core core;
  std::shared_ptr<DeviceLink> link;
  std::shared_ptr<WireSocket> socket;
  uint64_t connection = 0;

  Beating() : core(Core::Options{clock.function(), [](const std::string&) {}}) {
    core.setIdentity(identity());
    link = installDeviceLink(core);
  }

  void settle() { core.routingThread().waitIdle(); }

  /** Opens a socket and returns the greeting's ping, unanswered. */
  std::string open(bool pingCarriesPayload = true) {
    socket = std::make_shared<WireSocket>(pingCarriesPayload);
    connection = core.transportOpened(socket, "ws://localhost:9230/device");
    CHECK(connection != 0);
    settle();
    const auto greeting = socket->take();
    CHECK_EQ(greeting.size(), 2u);
    CHECK(greeting[1].kind == Kind::Ping);
    return greeting[1].text;
  }

  void connect(bool pingCarriesPayload = true) { pong(open(pingCarriesPayload)); }

  void pong(const std::optional<std::string>& payload) {
    core.transportPong(connection, payload);
    settle();
  }

  /** In steps, so every timer fires on time. */
  void advance(std::chrono::milliseconds by) {
    while (by > 0ms) {
      const auto step = std::min<std::chrono::milliseconds>(by, 1ms * 100);
      clock.advance(step);
      core.routingThread().wake();
      settle();
      by -= step;
    }
  }

  /** All at once, as when the routing thread was held up. */
  void jump(std::chrono::milliseconds by) {
    clock.advance(by);
    core.routingThread().wake();
    settle();
  }

  std::vector<std::string> pings() {
    settle();
    std::vector<std::string> payloads;
    for (const auto& message : socket->take()) {
      CHECK(message.kind == Kind::Ping);
      payloads.push_back(message.text);
    }
    return payloads;
  }
};

} // namespace

TEST(an_idle_socket_is_pinged_every_two_seconds) {
  for (const bool payloads : {true, false}) {
    Beating h;
    h.connect(payloads);
    std::string first;
    for (int i = 0; i < 20; i++) {
      h.advance(1'900ms);
      CHECK_EQ(h.pings().size(), 0u);
      h.advance(100ms);
      const auto sent = h.pings();
      CHECK_EQ(sent.size(), 1u);
      // Nothing else was sent, so each carries the bytes of the greeting, as an acknowledgement ping does.
      if (first.empty()) first = sent[0];
      CHECK_EQ(sent[0], first);
      h.pong(payloads ? std::optional(sent[0]) : std::nullopt);
      CHECK_EQ(h.pings().size(), 0u); // the pong asks for nothing
    }
    CHECK_EQ(h.socket->closedWith(), 0);
    CHECK_EQ(h.link->unsentBytes(h.connection), 0u);
  }
}

TEST(a_socket_that_stops_answering_is_closed_after_six_seconds) {
  for (const bool payloads : {true, false}) {
    Beating h;
    h.connect(payloads);
    h.advance(2'000ms);
    CHECK_EQ(h.pings().size(), 1u); // never answered
    h.advance(5'900ms);
    CHECK_EQ(h.pings().size(), 2u); // still pinging, at 4 s and 6 s
    CHECK_EQ(h.socket->closedWith(), 0);
    h.advance(100ms);
    CHECK_EQ(h.socket->closedWith(), 4002);
    CHECK_EQ(h.socket->closeReason(), std::string("no pong from the hub in 6 s"));
    CHECK_EQ(h.socket->closes(), 1);
    // Nothing more, although the platform has not reported the close yet.
    h.advance(10'000ms);
    CHECK_EQ(h.pings().size(), 0u);
    CHECK_EQ(h.socket->closes(), 1);
  }
}

TEST(a_greeting_that_gets_no_pong_closes_the_socket_too) {
  Beating h;
  h.open();
  h.advance(5'900ms);
  CHECK_EQ(h.socket->closedWith(), 0);
  h.advance(100ms);
  CHECK_EQ(h.socket->closedWith(), 4002);
}

TEST(any_pong_starts_the_count_again) {
  for (const bool payloads : {true, false}) {
    Beating h;
    h.connect(payloads);
    h.advance(2'000ms);
    const auto first = h.pings();
    h.advance(5'900ms); // two more unanswered
    CHECK_EQ(h.pings().size(), 2u);
    // The answer to the oldest, or on Android a pong that answers nothing of ours.
    h.pong(payloads ? std::optional<std::string>("not a count") : std::nullopt);
    h.pings(); // a payload that is no count asks again (§5.4)
    h.advance(100ms); // 8 s: when the count from the first ping would have run out
    CHECK_EQ(h.socket->closedWith(), 0);
    // Silence again: six seconds from the first ping after that pong (7.9 s with the re-asked one, else 8 s).
    h.advance(5'800ms);
    CHECK_EQ(h.socket->closedWith(), 0);
    h.advance(200ms);
    CHECK_EQ(h.socket->closedWith(), 4002);
  }
}

TEST(a_late_routing_thread_does_not_close_a_socket_that_answers) {
  Beating h;
  h.connect();
  h.jump(60'000ms);
  const auto sent = h.pings();
  CHECK_EQ(sent.size(), 1u);
  CHECK_EQ(h.socket->closedWith(), 0);
  h.pong(sent[0]);
  h.jump(60'000ms);
  CHECK_EQ(h.pings().size(), 1u);
  CHECK_EQ(h.socket->closedWith(), 0);
}

TEST(an_acknowledgement_ping_counts_for_the_heartbeat) {
  Beating h;
  h.connect();
  h.advance(1'500ms);
  CHECK(h.core.emit("Acme", "tick", std::nullopt));
  h.settle();
  auto sent = h.socket->take();
  CHECK_EQ(sent.size(), 2u); // the event and its ping
  h.pong(sent[1].text);
  h.advance(1'900ms); // 3.4 s: the heartbeat due at 2 s is not sent on top of the one at 1.5 s
  CHECK_EQ(h.pings().size(), 0u);
  h.advance(100ms);
  CHECK_EQ(h.pings().size(), 1u);
}

// A heartbeat ping goes out although the acknowledgement ping is unanswered. Its pong says less than
// the ones after it, so unsent bytes must follow the pings in order.
TEST(a_heartbeat_ping_never_acknowledges_what_was_sent_after_it) {
  for (const bool payloads : {true, false}) {
    Beating h;
    h.connect(payloads);
    h.advance(2'000ms);
    const auto beat = h.pings(); // idle: it covers the greeting only
    CHECK_EQ(beat.size(), 1u);

    CHECK(h.core.emit("Acme", "tick", std::nullopt));
    h.settle();
    auto sent = h.socket->take();
    CHECK_EQ(sent.size(), 1u); // one ping in flight: the heartbeat's is it
    const size_t event = sent[0].text.size();
    CHECK_EQ(h.link->unsentBytes(h.connection), event);

    h.pong(payloads ? std::optional(beat[0]) : std::nullopt);
    CHECK_EQ(h.link->unsentBytes(h.connection), event);
    const auto probe = h.pings();
    CHECK_EQ(probe.size(), 1u);

    h.pong(payloads ? std::optional(probe[0]) : std::nullopt);
    CHECK_EQ(h.link->unsentBytes(h.connection), 0u);
  }
}

TEST(pongs_without_a_payload_answer_pings_in_the_order_they_went_out) {
  Beating h;
  h.connect(false);
  CHECK(h.core.emit("Acme", "one", std::nullopt)); // pinged at once
  h.settle();
  const size_t one = h.socket->take()[0].text.size();
  CHECK(h.core.emit("Acme", "two", std::nullopt)); // waits: a ping is in flight
  h.settle();
  const size_t two = h.socket->take()[0].text.size();
  h.advance(2'000ms);
  CHECK_EQ(h.pings().size(), 1u); // the heartbeat's, after both events
  CHECK_EQ(h.link->unsentBytes(h.connection), one + two);

  h.pong(std::nullopt); // the first ping: the first event only
  CHECK_EQ(h.link->unsentBytes(h.connection), two);
  CHECK_EQ(h.pings().size(), 1u); // asks for the second

  CHECK(h.core.emit("Acme", "three", std::nullopt));
  h.settle();
  const size_t three = h.socket->take()[0].text.size();
  h.pong(std::nullopt); // the heartbeat's, which went out after the second
  CHECK_EQ(h.link->unsentBytes(h.connection), three);
  h.pong(std::nullopt); // the one asked for after the first pong: nothing new
  CHECK_EQ(h.link->unsentBytes(h.connection), three);
  CHECK_EQ(h.pings().size(), 1u); // asked once the second was answered
  h.pong(std::nullopt);
  CHECK_EQ(h.link->unsentBytes(h.connection), 0u);
  h.pong(std::nullopt); // a pong nobody is owed
  CHECK_EQ(h.link->unsentBytes(h.connection), 0u);
}

TEST(no_heartbeat_runs_while_no_socket_is_open) {
  Beating h;
  h.jump(60'000ms); // before the first
  h.connect();
  const auto old = h.socket;
  h.core.transportClosed(h.connection);
  h.settle();
  h.advance(60'000ms);
  CHECK_EQ(old->take().size(), 0u);
  CHECK_EQ(old->closedWith(), 0);

  // The next socket starts its own count.
  h.connect();
  h.advance(2'000ms);
  CHECK_EQ(h.pings().size(), 1u);
  h.advance(5'900ms);
  CHECK_EQ(h.socket->closedWith(), 0);
  h.advance(100ms);
  CHECK_EQ(h.socket->closedWith(), 4002);
  CHECK_EQ(old->closedWith(), 0);
}

#include "link_support.hpp"

using namespace test;
using namespace std::chrono_literals;
using Kind = wire::Outbound::Kind;

namespace {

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

  void advance(std::chrono::milliseconds by) {
    while (by > 0ms) {
      const auto step = std::min<std::chrono::milliseconds>(by, 1ms * 100);
      clock.advance(step);
      core.routingThread().wake();
      settle();
      by -= step;
    }
  }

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

}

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
      if (first.empty()) first = sent[0];
      CHECK_EQ(sent[0], first);
      h.pong(payloads ? std::optional(sent[0]) : std::nullopt);
      CHECK_EQ(h.pings().size(), 0u);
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
    CHECK_EQ(h.pings().size(), 1u);
    h.advance(5'900ms);
    CHECK_EQ(h.pings().size(), 0u);
    CHECK_EQ(h.socket->closedWith(), 0);
    h.advance(100ms);
    CHECK_EQ(h.socket->closedWith(), 4002);
    CHECK_EQ(h.socket->closeReason(), std::string("no pong from the hub in 6 s"));
    CHECK_EQ(h.socket->closes(), 1);
    h.advance(10'000ms);
    CHECK_EQ(h.pings().size(), 0u);
    CHECK_EQ(h.socket->closes(), 1);
  }
}

TEST(no_second_ping_goes_out_while_one_is_unanswered) {
  for (const bool payloads : {true, false}) {
    Beating h;
    h.connect(payloads);
    h.advance(500ms);
    CHECK(h.core.emit("Acme", "one", std::nullopt));
    h.settle();
    CHECK_EQ(h.socket->take().size(), 2u);

    h.advance(3'000ms);
    CHECK(h.core.emit("Acme", "two", std::nullopt));
    h.settle();
    CHECK_EQ(h.socket->take().size(), 1u);
    h.advance(2'900ms);
    CHECK_EQ(h.pings().size(), 0u);
    CHECK_EQ(h.socket->closedWith(), 0);
    h.advance(100ms);
    CHECK_EQ(h.socket->closedWith(), 4002);
    CHECK_EQ(h.pings().size(), 0u);
  }
}

TEST(a_heartbeat_due_while_a_ping_waits_to_be_written_adds_none) {
  for (const bool payloads : {true, false}) {
    Beating h;
    h.connect(payloads);
    CHECK(h.core.emit("Acme", "one", std::nullopt));
    h.settle();
    const auto first = h.socket->take();
    CHECK_EQ(first.size(), 2u);
    CHECK(h.core.emit("Acme", "two", std::nullopt));
    h.settle();
    CHECK_EQ(h.socket->take().size(), 1u);

    h.clock.advance(2'000ms);
    h.pong(payloads ? std::optional(first[1].text) : std::nullopt);
    CHECK_EQ(h.pings().size(), 1u);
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
    CHECK_EQ(h.pings().size(), 1u);
    h.advance(5'900ms);
    h.pong(payloads ? std::optional<std::string>("not a count") : std::nullopt);
    CHECK_EQ(h.pings().size(), 1u);
    h.advance(100ms);
    CHECK_EQ(h.socket->closedWith(), 0);
    h.advance(5'800ms);
    CHECK_EQ(h.socket->closedWith(), 0);
    h.advance(100ms);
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
  CHECK_EQ(sent.size(), 2u);
  h.pong(sent[1].text);
  h.advance(1'900ms);
  CHECK_EQ(h.pings().size(), 0u);
  h.advance(100ms);
  CHECK_EQ(h.pings().size(), 1u);
}

TEST(a_heartbeat_ping_never_acknowledges_what_was_sent_after_it) {
  for (const bool payloads : {true, false}) {
    Beating h;
    h.connect(payloads);
    h.advance(2'000ms);
    const auto beat = h.pings();
    CHECK_EQ(beat.size(), 1u);

    CHECK(h.core.emit("Acme", "tick", std::nullopt));
    h.settle();
    auto sent = h.socket->take();
    CHECK_EQ(sent.size(), 1u);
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

TEST(a_pong_without_a_payload_answers_the_one_ping_in_flight) {
  Beating h;
  h.connect(false);
  CHECK(h.core.emit("Acme", "one", std::nullopt));
  h.settle();
  const size_t one = h.socket->take()[0].text.size();
  CHECK(h.core.emit("Acme", "two", std::nullopt));
  h.settle();
  const size_t two = h.socket->take()[0].text.size();
  h.advance(2'000ms);
  CHECK_EQ(h.pings().size(), 0u);
  CHECK_EQ(h.link->unsentBytes(h.connection), one + two);

  h.pong(std::nullopt);
  CHECK_EQ(h.link->unsentBytes(h.connection), two);
  CHECK_EQ(h.pings().size(), 1u);
  h.pong(std::nullopt);
  CHECK_EQ(h.link->unsentBytes(h.connection), 0u);
  CHECK_EQ(h.pings().size(), 0u);
  h.pong(std::nullopt);
  CHECK_EQ(h.link->unsentBytes(h.connection), 0u);
}

TEST(no_heartbeat_runs_while_no_socket_is_open) {
  Beating h;
  h.jump(60'000ms);
  h.connect();
  const auto old = h.socket;
  h.core.transportClosed(h.connection);
  h.settle();
  h.advance(60'000ms);
  CHECK_EQ(old->take().size(), 0u);
  CHECK_EQ(old->closedWith(), 0);

  h.connect();
  h.advance(2'000ms);
  CHECK_EQ(h.pings().size(), 1u);
  h.advance(5'900ms);
  CHECK_EQ(h.socket->closedWith(), 0);
  h.advance(100ms);
  CHECK_EQ(h.socket->closedWith(), 4002);
  CHECK_EQ(old->closedWith(), 0);
}

// Helpers for the link's host tests: a wire::Link driven by hand, a socket that records what it is
// given in order, and byte helpers.
#pragma once

#include "support.hpp"

#include "link/DeviceLink.hpp"
#include "link/Envelope.hpp"

#include <fstream>
#include <map>
#include <sstream>

namespace test {

inline std::string toHex(const uint8_t* bytes, size_t length) {
  static const char* const digits = "0123456789abcdef";
  std::string out;
  out.reserve(length * 2);
  for (size_t i = 0; i < length; i++) {
    out += digits[bytes[i] >> 4];
    out += digits[bytes[i] & 0xf];
  }
  return out;
}

inline std::vector<uint8_t> fromHex(const std::string& hex) {
  const auto value = [](char c) { return c <= '9' ? c - '0' : c - 'a' + 10; };
  std::vector<uint8_t> out(hex.size() / 2);
  for (size_t i = 0; i < out.size(); i++) out[i] = static_cast<uint8_t>(value(hex[2 * i]) * 16 + value(hex[2 * i + 1]));
  return out;
}

inline std::string fnv1a(const std::vector<uint8_t>& bytes) {
  uint32_t hash = 0x811c9dc5;
  for (const uint8_t byte : bytes) hash = (hash ^ byte) * 0x01000193;
  char out[9];
  std::snprintf(out, sizeof(out), "%x", hash);
  return out;
}

inline std::vector<uint8_t> dataFrame(uint32_t number, size_t length, uint8_t fill) {
  const std::vector<uint8_t> payload(length, fill);
  return wire::encodeEnvelope(wire::EnvelopeType::Data, number, payload.data(), payload.size());
}

/** A frame as the transcripts write it. */
inline std::string describeFrame(const std::vector<uint8_t>& bytes) {
  if (bytes.size() > 5 && bytes[0] == 2 &&
      std::all_of(bytes.begin() + 5, bytes.end(), [&](uint8_t b) { return b == bytes[5]; })) {
    return "data " + std::to_string(wire::getU32(bytes.data() + 1)) + " " + std::to_string(bytes.size() - 5) + " " +
           std::to_string(bytes[5]);
  }
  return "bin " + toHex(bytes.data(), bytes.size());
}

inline std::string fixture(const std::string& name) {
  std::ifstream file(std::string(ND_LINK_FIXTURES) + "/" + name, std::ios::binary);
  CHECK(file.good());
  std::stringstream text;
  text << file.rdbuf();
  return text.str();
}

/** One wire::Link with a clock, run by hand on the test's thread. */
struct PureLink {
  wire::Time time{std::chrono::milliseconds(1'000'000)};
  wire::Env env;
  std::vector<std::function<void()>> deferred;
  std::vector<std::string> warnings;
  std::shared_ptr<wire::Link> link;
  int ids = 0;

  explicit PureLink(const std::string& prefix = "w", bool dialing = true, bool pingCarriesPayload = true) {
    env.now = [this] { return time; };
    env.warn = [this](std::string message) { warnings.push_back(std::move(message)); };
    env.defer = [this](std::function<void()> callback) { deferred.push_back(std::move(callback)); };
    env.generateId = [this, prefix] { return prefix + std::to_string(++ids); };
    link = wire::Link::create(env, wire::Link::Options{dialing, pingCarriesPayload});
  }

  /** Pumps and runs callbacks until there is nothing left, then returns what went to the socket. */
  std::vector<wire::Outbound> run() {
    while (true) {
      link->pump();
      if (deferred.empty()) break;
      for (const auto& callback : std::exchange(deferred, {})) callback();
    }
    return link->takeOutbox();
  }

  std::vector<std::string> sent() {
    std::vector<std::string> out;
    for (const auto& message : run()) {
      if (message.kind == wire::Outbound::Kind::Text) out.push_back("text " + message.text);
      if (message.kind == wire::Outbound::Kind::Ping) out.push_back("ping " + message.text);
      if (message.kind == wire::Outbound::Kind::Binary) out.push_back(describeFrame(message.bytes));
    }
    return out;
  }

  void receive(const std::vector<uint8_t>& frame) { link->receive(frame.data(), frame.size()); }
  void advance(std::chrono::milliseconds by) {
    time += by;
    link->expire();
  }
};

/** A socket that keeps everything it is given, in one order. */
class WireSocket : public Transport {
public:
  explicit WireSocket(bool pingCarriesPayload = true) : _pingCarriesPayload(pingCarriesPayload) {}

  void sendText(std::string text) override { add(wire::Outbound{wire::Outbound::Kind::Text, std::move(text), {}}); }
  void sendBinary(std::vector<uint8_t> frame) override {
    add(wire::Outbound{wire::Outbound::Kind::Binary, {}, std::move(frame)});
  }
  void sendPing(const std::string& payload) override { add(wire::Outbound{wire::Outbound::Kind::Ping, payload, {}}); }
  bool pingCarriesPayload() const override { return _pingCarriesPayload; }
  void close(uint16_t code, const std::string& reason) override {
    {
      std::lock_guard lock(_mutex);
      _closeReason = reason;
    }
    _closes++;
    _closedWith.store(code);
  }

  std::vector<wire::Outbound> take() {
    std::lock_guard lock(_mutex);
    return std::exchange(_sent, {});
  }
  int closedWith() const { return _closedWith.load(); }
  int closes() const { return _closes.load(); }
  std::string closeReason() {
    std::lock_guard lock(_mutex);
    return _closeReason;
  }

private:
  void add(wire::Outbound message) {
    std::lock_guard lock(_mutex);
    _sent.push_back(std::move(message));
  }

  const bool _pingCarriesPayload;
  std::mutex _mutex;
  std::vector<wire::Outbound> _sent;
  std::atomic<int> _closedWith{0};
  std::string _closeReason;
  std::atomic<int> _closes{0};
};

} // namespace test

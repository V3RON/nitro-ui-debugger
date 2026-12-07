// A small test runner, a fake transport and a fake clock for the core's host tests.
#pragma once

#include "core/Core.hpp"
#include "core/Json.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace test {

using namespace nitrodebugger;

// ---- Runner ----

struct Case {
  const char* name;
  void (*run)();
};

inline std::vector<Case>& cases() {
  static std::vector<Case> all;
  return all;
}

struct Registration {
  Registration(const char* name, void (*run)()) { cases().push_back({name, run}); }
};

#define TEST(name)                                                    \
  static void name();                                                 \
  static const ::test::Registration name##_registration{#name, name}; \
  static void name()

// A failed check ends the run: the state of a threaded core is not worth reusing.
#define CHECK(condition)                                                                       \
  do {                                                                                         \
    if (!(condition)) {                                                                        \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #condition);       \
      std::abort();                                                                            \
    }                                                                                          \
  } while (0)

#define CHECK_EQ(actual, expected)                                                             \
  do {                                                                                         \
    const std::string actualValue = ::test::show(actual);                                      \
    const std::string expectedValue = ::test::show(expected);                                  \
    if (actualValue != expectedValue) {                                                        \
      std::fprintf(stderr, "%s:%d: %s\n  actual:   %s\n  expected: %s\n", __FILE__, __LINE__,  \
                   #actual, actualValue.c_str(), expectedValue.c_str());                       \
      std::abort();                                                                            \
    }                                                                                          \
  } while (0)

inline std::string show(const std::string& value) { return value; }
inline std::string show(const char* value) { return value; }
inline std::string show(bool value) { return value ? "true" : "false"; }
template <typename Number>
std::string show(Number value) { return std::to_string(value); }
inline std::string show(const std::vector<std::string>& values) {
  std::string out;
  for (const auto& value : values) out += "\n    " + value.substr(0, 300);
  return out;
}

inline bool contains(const std::string& text, const std::string& part) {
  return text.find(part) != std::string::npos;
}

/** Waits for another thread, failing instead of hanging. */
inline void await(const std::function<bool()>& condition) {
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(20);
  while (!condition()) {
    CHECK(std::chrono::steady_clock::now() < deadline);
    std::this_thread::yield();
  }
}

// ---- Fakes ----

class FakeTransport : public Transport {
public:
  void sendText(std::string text) override {
    std::lock_guard lock(_mutex);
    _texts.push_back(std::move(text));
  }
  void sendBinary(std::vector<uint8_t> frame) override {
    std::lock_guard lock(_mutex);
    _frames.push_back(std::move(frame));
  }
  void close(uint16_t code, const std::string&) override { _closedWith.store(code); }

  /** Returns what was sent since the last call. */
  std::vector<std::string> take() {
    std::lock_guard lock(_mutex);
    return std::exchange(_texts, {});
  }
  std::vector<std::vector<uint8_t>> takeFrames() {
    std::lock_guard lock(_mutex);
    return std::exchange(_frames, {});
  }
  int closedWith() const { return _closedWith.load(); }

private:
  std::mutex _mutex;
  std::vector<std::string> _texts;
  std::vector<std::vector<uint8_t>> _frames;
  std::atomic<int> _closedWith{0};
};

class FakeClock {
public:
  RoutingThread::Clock function() {
    return [this] { return RoutingThread::TimePoint(std::chrono::milliseconds(_millis.load())); };
  }
  void advance(std::chrono::milliseconds by) { _millis.fetch_add(by.count()); }

private:
  std::atomic<long long> _millis{1'000'000};
};

inline Identity identity() {
  Identity value;
  value.platform = "ios";
  value.appId = "dev.example.app";
  value.stableId = "IDFV-1";
  value.name = "Test \"Phone\"";
  value.model = "iPhone18,1";
  value.osVersion = "27.2";
  value.pid = 42;
  return value;
}

struct Harness {
  FakeClock clock;
  Core core;
  std::shared_ptr<FakeTransport> transport;
  uint64_t connection = 0;

  Harness() : core(Core::Options{clock.function(), [](const std::string&) {}}) { core.setIdentity(identity()); }

  /** Opens a socket and discards the greeting. */
  void connect() {
    open();
    transport->take();
  }

  void open() {
    transport = std::make_shared<FakeTransport>();
    connection = core.transportOpened(transport, "ws://localhost:9230/device");
    CHECK(connection != 0);
  }

  void disconnect() {
    core.transportClosed(connection);
    settle();
  }

  void settle() { core.routingThread().waitIdle(); }

  void advance(std::chrono::milliseconds by) {
    clock.advance(by);
    core.routingThread().wake();
    settle();
  }

  /** A text frame from the hub, handled before this returns. */
  void receive(const std::string& text) {
    core.transportText(connection, text);
    settle();
  }

  std::vector<std::string> sent() {
    settle();
    return transport->take();
  }

  /** The one message sent since the last look. */
  std::string only() {
    const auto messages = sent();
    CHECK_EQ(messages, std::vector<std::string>(messages.begin(), messages.begin() + std::min<size_t>(1, messages.size())));
    CHECK(messages.size() == 1);
    return messages[0];
  }
};

inline std::string errorOf(const std::string& message) {
  const auto parsed = json::parseMessage(message);
  CHECK(parsed && parsed->error);
  return parsed->error->code;
}

/** A handler that answers with the params it got. */
inline Handler echo() {
  return [](const Request& request, Responder respond) { respond(Result::success(request.params)); };
}

/** Records the results of calls. */
struct Results {
  std::mutex mutex;
  std::vector<std::string> values;

  Completion completion() {
    return [this](const Result& result) {
      std::lock_guard lock(mutex);
      values.push_back(result.ok() ? "ok " + result.json : result.error->code + ": " + result.error->message);
    };
  }
  std::vector<std::string> take() {
    std::lock_guard lock(mutex);
    return std::exchange(values, {});
  }
  /** The one result since the last look. */
  std::string one() {
    const auto taken = take();
    CHECK_EQ(taken.size(), 1u);
    return taken[0];
  }
};

} // namespace test

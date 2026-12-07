#pragma once

#include "Stream.hpp"

#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace nitrodebugger::wire {

inline constexpr size_t kUnsentMark = 256 * 1024;
inline constexpr size_t kPriorityShare = 64 * 1024;

struct Outbound {
  enum class Kind { Text, Binary, Ping };
  Kind kind;
  std::string text;
  std::vector<uint8_t> bytes;
};

class Scheduler {
public:
  explicit Scheduler(bool pingCarriesPayload) : _pingCarriesPayload(pingCarriesPayload) {}

  void text(std::string text);
  void binary(std::vector<uint8_t> bytes);
  void open(std::shared_ptr<Stream> stream, std::vector<uint8_t> bytes);
  void reset(std::shared_ptr<Stream> stream, std::vector<uint8_t> bytes);
  void addBulk(std::shared_ptr<Stream> stream);
  void removeBulk(Stream& stream);

  void pump();
  void ping();
  bool pong(const std::optional<std::string>& payload);
  size_t unsentBytes() const { return _closed ? 0 : static_cast<size_t>(_sent - _acked); }
  std::vector<Outbound> takeOutbox();
  void close();

private:
  enum class Hook { None, Open, Reset };
  struct Priority {
    Outbound message;
    std::shared_ptr<Stream> stream;
    Hook hook = Hook::None;
  };
  struct Unacknowledged {
    uint64_t end;
    std::shared_ptr<Stream> stream;
  };

  void queue(Priority priority);
  void sendPriority();
  void sendBulk();
  void transmit(Outbound message, size_t size);
  void probe();

  const bool _pingCarriesPayload;
  std::deque<Priority> _priority;
  std::deque<std::shared_ptr<Stream>> _ring;
  std::vector<Outbound> _outbox;
  size_t _prioritySinceBulk = 0;
  uint64_t _sent = 0;
  uint64_t _acked = 0;
  std::optional<uint64_t> _probe;
  std::set<uint64_t> _outstanding;
  std::deque<Unacknowledged> _unacknowledged;
  bool _closed = false;
};

}

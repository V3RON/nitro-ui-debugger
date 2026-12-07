#include "../core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "Scheduler.hpp"

#include <algorithm>
#include <charconv>
#include <utility>

namespace nitrodebugger::wire {
namespace {

std::optional<uint64_t> parseCount(const std::optional<std::string>& payload) {
  if (!payload || payload->empty()) return std::nullopt;
  uint64_t count = 0;
  const char* const end = payload->data() + payload->size();
  const auto [parsed, error] = std::from_chars(payload->data(), end, count);
  if (error != std::errc() || parsed != end) return std::nullopt;
  return count;
}

} // namespace

void Scheduler::queue(Priority priority) {
  if (!_closed) _priority.push_back(std::move(priority));
}

void Scheduler::text(std::string text) {
  queue(Priority{{Outbound::Kind::Text, std::move(text), {}}, nullptr, Hook::None});
}

void Scheduler::binary(std::vector<uint8_t> bytes) {
  queue(Priority{{Outbound::Kind::Binary, {}, std::move(bytes)}, nullptr, Hook::None});
}

void Scheduler::open(std::shared_ptr<Stream> stream, std::vector<uint8_t> bytes) {
  queue(Priority{{Outbound::Kind::Binary, {}, std::move(bytes)}, std::move(stream), Hook::Open});
}

void Scheduler::reset(std::shared_ptr<Stream> stream, std::vector<uint8_t> bytes) {
  queue(Priority{{Outbound::Kind::Binary, {}, std::move(bytes)}, std::move(stream), Hook::Reset});
}

void Scheduler::addBulk(std::shared_ptr<Stream> stream) {
  if (_closed || stream->inBulkRing) return;
  stream->inBulkRing = true;
  _ring.push_back(std::move(stream));
}

void Scheduler::removeBulk(Stream& stream) {
  if (!stream.inBulkRing) return;
  stream.inBulkRing = false;
  std::erase_if(_ring, [&stream](const auto& other) { return other.get() == &stream; });
}

void Scheduler::pump() {
  while (!_closed) {
    const bool canBulk = !_ring.empty() && unsentBytes() < kUnsentMark;
    const bool bulkDue = canBulk && _prioritySinceBulk >= kPriorityShare;
    if (!_priority.empty() && !bulkDue) {
      sendPriority();
    } else if (canBulk) {
      sendBulk();
    } else {
      break;
    }
  }
}

void Scheduler::sendPriority() {
  Priority next = std::move(_priority.front());
  _priority.pop_front();
  const bool isText = next.message.kind == Outbound::Kind::Text;
  const size_t size = isText ? next.message.text.size() : next.message.bytes.size();
  _prioritySinceBulk += size;
  if (next.hook == Hook::Open) next.stream->openHanded();
  if (next.hook == Hook::Reset) next.stream->resetHanded();
  transmit(std::move(next.message), size);
}

void Scheduler::sendBulk() {
  const std::shared_ptr<Stream> stream = std::move(_ring.front());
  _ring.pop_front();
  std::optional<BulkMessage> message = stream->takeNext();
  if (stream->hasNext()) {
    _ring.push_back(stream);
  } else {
    stream->inBulkRing = false;
  }
  if (!message) return;
  _prioritySinceBulk = 0;
  stream->handed(*message);
  const size_t size = message->bytes.size();
  if (!message->end) _unacknowledged.push_back(Unacknowledged{_sent + size, stream});
  transmit(Outbound{Outbound::Kind::Binary, {}, std::move(message->bytes)}, size);
}

void Scheduler::transmit(Outbound message, size_t size) {
  _outbox.push_back(std::move(message));
  _sent += size;
  probe();
}

void Scheduler::probe() {
  if (!_probe && _sent != _acked) ping();
}

void Scheduler::heartbeat() {
  ping();
}

void Scheduler::ping() {
  if (_closed) return;
  if (!_probe) _probe = _sent;
  if (_pingCarriesPayload) {
    _outstanding.insert(_sent);
  } else {
    _unanswered.push_back(_sent);
  }
  _outbox.push_back(Outbound{Outbound::Kind::Ping, std::to_string(_sent), {}});
}

bool Scheduler::pong(const std::optional<std::string>& payload) {
  if (_closed) return false;
  uint64_t count = 0;
  if (_pingCarriesPayload) {
    if (!_probe) return false;
    const auto named = parseCount(payload);
    if (!named || !_outstanding.contains(*named)) {
      // A peer may answer only the newest of several pings (RFC 6455 §5.5.3). A pong for something
      // else means our probe's answer may never come: ask again.
      _probe.reset();
      probe();
      return false;
    }
    count = *named;
    _outstanding.erase(_outstanding.begin(), _outstanding.upper_bound(count));
    _probe.reset();
  } else {
    // A pong answers the oldest ping still unanswered: the peer read what had been sent when that one went out.
    if (_unanswered.empty()) return false;
    count = _unanswered.front();
    _unanswered.pop_front();
    if (!_probe) return false;
    if (count >= *_probe) _probe.reset();
  }
  _acked = count;
  while (!_unacknowledged.empty() && _unacknowledged.front().end <= _acked) {
    const std::shared_ptr<Stream> stream = std::move(_unacknowledged.front().stream);
    _unacknowledged.pop_front();
    stream->written();
  }
  probe();
  return true;
}

std::vector<Outbound> Scheduler::takeOutbox() {
  return std::exchange(_outbox, {});
}

void Scheduler::close() {
  _closed = true;
  _priority.clear();
  for (const auto& stream : _ring) stream->inBulkRing = false;
  _ring.clear();
  _unacknowledged.clear();
  _outbox.clear();
}

} // namespace nitrodebugger::wire

#endif

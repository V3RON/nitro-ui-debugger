#include "../core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "Link.hpp"

#include "Envelope.hpp"

#include <algorithm>
#include <utility>

namespace nitrodebugger::wire {
namespace {

std::optional<ChannelError> errorOf(std::optional<ResetReason> reason) {
  if (!reason) return std::nullopt;
  switch (*reason) {
    case ResetReason::Aborted: return ChannelError::Aborted;
    case ResetReason::Stalled: return ChannelError::Stalled;
    case ResetReason::NotAccepted: return ChannelError::NotAccepted;
    case ResetReason::Invalid: return ChannelError::Invalid;
  }
  return std::nullopt;
}

} // namespace

std::vector<std::shared_ptr<Stream>> Link::streams() const {
  std::vector<std::shared_ptr<Stream>> all;
  all.reserve(_channels.size());
  for (const auto& [number, stream] : _channels) all.push_back(stream);
  return all;
}

void Link::receive(const uint8_t* bytes, size_t length) {
  if (_closed) return;
  const auto envelope = parseEnvelope(bytes, length);
  if (!envelope) return warn("a message too short to read");
  if (!isEnvelopeType(envelope->type)) return warn("an unknown envelope type");
  const auto type = static_cast<EnvelopeType>(envelope->type);
  if (type == EnvelopeType::Open) return onOpen(envelope->number, envelope->payload, envelope->length);
  const auto found = _channels.find(envelope->number);
  if (found == _channels.end()) {
    if (!isLate(envelope->number)) warn("a channel number the peer never opened");
    return;
  }
  const std::shared_ptr<Stream> stream = found->second;
  switch (type) {
    case EnvelopeType::Data: return stream->onData(envelope->payload, envelope->length);
    case EnvelopeType::End: return stream->onEnd();
    case EnvelopeType::Stop: return stream->onStop();
    case EnvelopeType::Credit: return stream->onCredit(parseCredit(envelope->payload, envelope->length));
    case EnvelopeType::Reset: return stream->onReset(errorOf(parseResetReason(envelope->payload, envelope->length)));
    case EnvelopeType::Open: return;
  }
}

void Link::pong(const std::optional<std::string>& payload) {
  if (!_scheduler.pong(payload)) return;
  for (const auto& stream : streams()) stream->transportMoved();
}

std::shared_ptr<Stream> Link::openStream() {
  if (_nextOwn > kMaxChannelNumber) {
    _env.warn("link: this side has used every channel number on the connection");
    return nullptr;
  }
  const auto taken = [this](const std::string& id) {
    return std::any_of(_channels.begin(), _channels.end(), [&id](const auto& entry) { return entry.second->id == id; });
  };
  std::string id = _env.generateId();
  while (isChannelId(id) && taken(id)) id = _env.generateId();
  if (!isChannelId(id)) {
    _env.warn("link: `generateId` must make ids of 1 to 32 characters from [A-Za-z0-9-]");
    return nullptr;
  }
  const auto number = static_cast<uint32_t>(_nextOwn);
  _nextOwn += 2;
  auto stream = std::make_shared<Stream>(_env, weak_from_this(), number, std::move(id), true);
  _channels.emplace(number, stream);
  _ownOpen += 1;
  stream->start();
  return stream;
}

std::shared_ptr<Stream> Link::tryOpen() {
  if (_closed || _ownOpen >= kOpenLimit || !_waiters.empty()) return nullptr;
  return openStream();
}

void Link::open(Opened opened) {
  if (!_closed && (_ownOpen >= kOpenLimit || !_waiters.empty())) {
    _waiters.push_back(std::move(opened));
    return;
  }
  const std::shared_ptr<Stream> stream = _closed ? nullptr : openStream();
  _env.defer([opened = std::move(opened), stream] { opened(stream); });
}

void Link::drainWaiters() {
  while (!_waiters.empty() && _ownOpen < kOpenLimit && !_closed) {
    Opened opened = std::move(_waiters.front());
    _waiters.pop_front();
    const std::shared_ptr<Stream> stream = openStream();
    _env.defer([opened = std::move(opened), stream] { opened(stream); });
  }
}

std::shared_ptr<Stream> Link::accept(const std::string& id) {
  const auto found = _unaccepted.find(id);
  if (found == _unaccepted.end()) return nullptr;
  std::shared_ptr<Stream> stream = found->second;
  _unaccepted.erase(found);
  stream->markAccepted();
  return stream;
}

void Link::streamDone(Stream& stream) {
  const auto found = _channels.find(stream.number);
  if (found == _channels.end() || found->second.get() != &stream) return;
  const std::shared_ptr<Stream> keep = found->second;
  _channels.erase(found);
  if (const auto waiting = _unaccepted.find(keep->id); waiting != _unaccepted.end() && waiting->second == keep) {
    _unaccepted.erase(waiting);
  }
  if (keep->ownedByUs) {
    _ownOpen -= 1;
  } else {
    _peerOpen -= 1;
  }
  drainWaiters();
}

bool Link::awaitsNames() const {
  return std::any_of(_channels.begin(), _channels.end(), [](const auto& entry) { return entry.second->unnamed(); });
}

void Link::named(const std::vector<std::string>& ids) {
  if (ids.empty()) return;
  for (const auto& stream : streams()) {
    if (stream->unnamed() && std::find(ids.begin(), ids.end(), stream->id) != ids.end()) stream->named();
  }
}

void Link::close() {
  if (_closed) return;
  _closed = true;
  _scheduler.close();
  for (auto& opened : std::exchange(_waiters, {})) {
    _env.defer([opened = std::move(opened)] { opened(nullptr); });
  }
  for (const auto& stream : streams()) stream->closeWith(ChannelError::Closed);
  _channels.clear();
  _unaccepted.clear();
}

bool Link::isLate(uint32_t number) const {
  if (number < 1) return false;
  if (number % 2 == _ownParity) return number < _nextOwn;
  return number <= _highestPeer;
}

void Link::onOpen(uint32_t number, const uint8_t* payload, size_t length) {
  if (number % 2 == _ownParity || number < 1) return warn("an OPEN with the wrong parity");
  if (number <= _highestPeer) {
    return warn(_channels.contains(number) ? "an OPEN reusing a live number" : "an OPEN reusing an ended number");
  }
  if (_peerOpen >= kOpenLimit) return warn("a 65th OPEN from the peer");
  auto id = parseChannelId(payload, length);
  if (!id) return warn("an OPEN with an id outside [A-Za-z0-9-]{1,32}");
  if (_unaccepted.contains(*id)) return warn("an OPEN reusing an id not yet accepted");
  _highestPeer = number;
  auto stream = std::make_shared<Stream>(_env, weak_from_this(), number, std::move(*id), false);
  _channels.emplace(number, stream);
  _unaccepted.emplace(stream->id, stream);
  _peerOpen += 1;
  stream->start();
}

std::optional<Time> Link::nextDeadline() const {
  std::optional<Time> next;
  for (const auto& [number, stream] : _channels) {
    const auto deadline = stream->deadline();
    if (deadline && (!next || deadline->at < *next)) next = deadline->at;
  }
  return next;
}

void Link::expire() {
  const Time now = _env.now();
  while (true) {
    std::shared_ptr<Stream> due;
    std::optional<Deadline> earliest;
    for (const auto& [number, stream] : _channels) {
      const auto deadline = stream->deadline();
      if (deadline && deadline->at <= now && (!earliest || *deadline < *earliest)) {
        earliest = deadline;
        due = stream;
      }
    }
    if (!due) return;
    due->expire();
  }
}

} // namespace nitrodebugger::wire

#endif

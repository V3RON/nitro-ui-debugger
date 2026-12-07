#include "../core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "Stream.hpp"

#include "Envelope.hpp"
#include "Link.hpp"

#include <algorithm>
#include <utility>

namespace nitrodebugger::wire {
namespace {

ResetReason resetReasonOf(ChannelError error) {
  switch (error) {
    case ChannelError::Stalled: return ResetReason::Stalled;
    case ChannelError::NotAccepted: return ResetReason::NotAccepted;
    case ChannelError::Invalid: return ResetReason::Invalid;
    default: return ResetReason::Aborted;
  }
}

} // namespace

Stream::Stream(Env& env, std::weak_ptr<Link> link, uint32_t number, std::string id, bool ownedByUs)
    : number(number),
      id(std::move(id)),
      ownedByUs(ownedByUs),
      _env(env),
      _link(std::move(link)),
      _openHanded(!ownedByUs),
      _allowance(kChannelWindow) {}

void Stream::start() {
  const auto link = _link.lock();
  if (!link) return;
  if (ownedByUs) {
    _unnamed = link->holdsStops();
    link->scheduler().open(shared_from_this(),
                           encodeEnvelope(EnvelopeType::Open, number, reinterpret_cast<const uint8_t*>(id.data()), id.size()));
  } else {
    _accept = link->deadlineIn(kAcceptWait);
  }
}

size_t Stream::credit() const {
  if (_failure || _endQueued || _stoppedByPeer) return 0;
  const uint64_t used = _handed + _queuedBytes;
  return _allowance > used ? static_cast<size_t>(_allowance - used) : 0;
}

void Stream::finish(Channel::Done done, std::optional<ChannelError> error) {
  if (done) _env.defer([done = std::move(done), error] { done(error); });
}

void Stream::finishRead(Channel::ReadDone done, ChannelRead read) {
  if (done) _env.defer([done = std::move(done), read = std::move(read)]() mutable { done(std::move(read)); });
}

void Stream::write(std::vector<uint8_t> bytes, Channel::Done done) {
  if (_failure) return finish(std::move(done), _failure);
  if (_stoppedByPeer) return finish(std::move(done), ChannelError::Stopped);
  if (_endQueued || _endRequested) return finish(std::move(done), ChannelError::Closed);
  _writes.push_back(Write{std::make_shared<const std::vector<uint8_t>>(std::move(bytes)), 0, std::move(done), false});
  advanceWrites();
}

void Stream::whenCredit(Channel::Done done) {
  if (_failure) return finish(std::move(done), _failure);
  if (_stoppedByPeer) return finish(std::move(done), ChannelError::Stopped);
  if (_endQueued) return finish(std::move(done), ChannelError::Closed);
  if (credit() > 0) return finish(std::move(done), std::nullopt);
  _creditWaiters.push_back(std::move(done));
  updateStall();
}

void Stream::end(Channel::Done done) {
  if (_failure) return finish(std::move(done), _failure);
  if (_stoppedByPeer) return finish(std::move(done), ChannelError::Stopped);
  if (_endQueued) return finish(std::move(done), std::nullopt);
  _endRequested = true;
  _writes.push_back(Write{nullptr, 0, std::move(done), true});
  advanceWrites();
}

/** Moves waiting writes into the window, one after the other, as a WritableStream does. */
void Stream::advanceWrites() {
  while (!_writes.empty() && !_failure && !_stoppedByPeer) {
    Write& front = _writes.front();
    if (front.end) {
      if (!_endQueued) {
        queueEnd();
        for (auto& waiter : std::exchange(_creditWaiters, {})) finish(std::move(waiter), ChannelError::Closed);
      }
    } else {
      const size_t remaining = front.bytes->size() - front.offset;
      const size_t length = std::min(credit(), remaining);
      if (remaining > 0 && length == 0) break;
      if (length > 0) take(front, length);
      if (front.offset < front.bytes->size()) continue;
    }
    finish(std::move(front.done), std::nullopt);
    _writes.pop_front();
  }
  updateStall();
}

void Stream::take(Write& write, size_t length) {
  for (size_t taken = 0; taken < length;) {
    const size_t piece = std::min(kMaxDataBytes, length - taken);
    _queue.push_back(Item{write.bytes, write.offset + taken, piece, false});
    _queuedBytes += piece;
    taken += piece;
  }
  write.offset += length;
  if (_openHanded) addBulk();
}

void Stream::addBulk() {
  if (const auto link = _link.lock()) link->scheduler().addBulk(shared_from_this());
}

void Stream::markAccepted() {
  _accept.reset();
}

void Stream::openHanded() {
  _openHanded = true;
  if (hasNext()) addBulk();
}

void Stream::resetHanded() {
  _resetHanded = true;
  checkDone();
}

std::optional<BulkMessage> Stream::takeNext() {
  if (_queue.empty()) return std::nullopt;
  const Item item = std::move(_queue.front());
  _queue.pop_front();
  if (item.end) return BulkMessage{encodeEnvelope(EnvelopeType::End, number), 0, true};
  return BulkMessage{encodeEnvelope(EnvelopeType::Data, number, item.source->data() + item.offset, item.length),
                     item.length, false};
}

void Stream::handed(const BulkMessage& message) {
  if (message.end) {
    _endHanded = true;
    checkDone();
    return;
  }
  _queuedBytes -= message.payload;
  _handed += message.payload;
  _inFlight += 1;
  updateStall();
}

void Stream::written() {
  _inFlight -= 1;
  updateStall();
}

void Stream::onData(const uint8_t* payload, size_t length) {
  if (_failure) return;
  if (_inEnded) return invalid("DATA after the direction ended");
  if (_stopSent) return;
  if (length > kMaxDataBytes) return invalid("DATA over 64 KiB");
  if (_received + length > kChannelWindow + _granted) return invalid("DATA past the allowed bytes");
  if (length == 0) return;
  _received += length;
  store(payload, length);
  deliver();
}

void Stream::onEnd() {
  if (_failure) {
    // The peer's END still ends its direction after this side failed; the slot frees once both are done.
    _inEnded = true;
    checkDone();
    return;
  }
  if (_inEnded) return invalid("END after the direction ended");
  _inEnded = true;
  deliver();
  checkDone();
}

void Stream::onStop() {
  if (_failure) return;
  if (_stoppedByPeer) return invalid("a second STOP for one direction");
  dropQueuedData();
  if (_endQueued) return;
  _stoppedByPeer = true;
  queueEnd();
  failOutgoing(ChannelError::Stopped);
}

void Stream::onCredit(std::optional<uint32_t> amount) {
  if (_failure) return;
  if (!amount || *amount < 1) return invalid("a CREDIT of 0");
  // Credit acknowledges bytes the peer received, so only bytes handed to the transport count.
  if (_allowance + *amount > _handed + kChannelWindow) return invalid("credit beyond 4 MiB outstanding");
  _allowance += *amount;
  _stall.reset();
  for (auto& waiter : std::exchange(_creditWaiters, {})) finish(std::move(waiter), std::nullopt);
  advanceWrites();
}

void Stream::onReset(std::optional<ChannelError> reason) {
  _resetReceived = true;
  if (!_failure) {
    fail(reason.value_or(ChannelError::Aborted),
         _resetQueued ? std::nullopt : std::optional<ChannelError>(ChannelError::Aborted));
  }
  checkDone();
}

void Stream::closeWith(ChannelError error) {
  _resetQueued = true;
  _done = true;
  fail(error, std::nullopt);
}

void Stream::abort() {
  if (_failure) return;
  fail(ChannelError::Aborted, ChannelError::Aborted);
}

void Stream::invalid(const std::string& rule) {
  _env.warn("link: channel " + id + " broke a rule: " + rule);
  fail(ChannelError::Invalid, ChannelError::Invalid);
}

void Stream::fail(ChannelError error, std::optional<ChannelError> send) {
  if (_failure) return;
  // The link may hold the only reference, and drops it below.
  const auto keep = shared_from_this();
  _failure = error;
  clearTimers();
  if (const auto link = _link.lock()) link->scheduler().removeBulk(*this);
  _queue.clear();
  _queuedBytes = 0;
  clearIncoming();
  failOutgoing(error);
  for (auto& read : std::exchange(_reads, {})) finishRead(std::move(read), ChannelRead{{}, false, error});
  if (send && !_resetQueued) {
    _resetQueued = true;
    if (const auto link = _link.lock()) link->scheduler().reset(keep, encodeReset(number, resetReasonOf(*send)));
  }
  checkDone();
}

void Stream::failOutgoing(ChannelError error) {
  _stall.reset();
  for (auto& write : std::exchange(_writes, {})) finish(std::move(write.done), error);
  for (auto& waiter : std::exchange(_creditWaiters, {})) finish(std::move(waiter), error);
}

void Stream::checkDone() {
  if (_done) return;
  const bool ours = _resetHanded || _endHanded;
  const bool theirs = _resetReceived || _inEnded;
  if (!ours || !theirs) return;
  _done = true;
  clearTimers();
  if (const auto link = _link.lock()) {
    link->scheduler().removeBulk(*this);
    link->streamDone(*this);
  }
}

void Stream::clearTimers() {
  _stall.reset();
  _accept.reset();
}

void Stream::dropQueuedData() {
  std::erase_if(_queue, [](const Item& item) { return !item.end; });
  _queuedBytes = 0;
  if (_queue.empty()) {
    if (const auto link = _link.lock()) link->scheduler().removeBulk(*this);
  }
}

void Stream::queueEnd() {
  _endQueued = true;
  _queue.push_back(Item{nullptr, 0, 0, true});
  if (_openHanded) addBulk();
}

void Stream::updateStall() {
  const auto link = _link.lock();
  const bool waiting = (!_writes.empty() && !_writes.front().end) || !_creditWaiters.empty();
  const bool peerHoldsEverything =
      _queuedBytes == 0 && (!link || link->scheduler().unsentBytes() == 0 || _inFlight == 0);
  if (!link || !waiting || !peerHoldsEverything || _failure) {
    _stall.reset();
    return;
  }
  if (!_stall) _stall = link->deadlineIn(kStallWait);
}

std::optional<Deadline> Stream::deadline() const {
  if (_stall && _accept) return std::min(*_stall, *_accept);
  return _stall ? _stall : _accept;
}

void Stream::expire() {
  if (_accept && (!_stall || *_accept < *_stall)) {
    _accept.reset();
    fail(ChannelError::NotAccepted, ChannelError::NotAccepted);
  } else if (_stall) {
    _stall.reset();
    fail(ChannelError::Stalled, ChannelError::Stalled);
  }
}

void Stream::read(Channel::ReadDone done) {
  if (_readClosed) return finishRead(std::move(done), ChannelRead{{}, true, std::nullopt});
  if (_failure) return finishRead(std::move(done), ChannelRead{{}, false, _failure});
  _reads.push_back(std::move(done));
  deliver();
}

void Stream::deliver() {
  while (!_reads.empty() && !_stopSent) {
    if (auto chunk = takeChunk()) {
      _readTotal += chunk->size();
      finishRead(std::move(_reads.front()), ChannelRead{std::move(*chunk), false, std::nullopt});
      _reads.pop_front();
      grant();
      continue;
    }
    if (_inEnded) {
      _readClosed = true;
      for (auto& read : std::exchange(_reads, {})) finishRead(std::move(read), ChannelRead{{}, true, std::nullopt});
    }
    break;
  }
}

// Fragments the reader has not asked for yet are packed into 64 KiB chunks, so a peer's stream of
// one-byte DATA messages costs no queue entry each.
void Stream::store(const uint8_t* payload, size_t length) {
  if (_inQueue.empty() && _inTail.empty() && !_reads.empty()) {
    _inQueue.emplace_back(payload, payload + length);
    return;
  }
  for (size_t offset = 0; offset < length;) {
    if (_inTail.empty()) _inTail.reserve(kMaxDataBytes);
    const size_t room = std::min(kMaxDataBytes - _inTail.size(), length - offset);
    _inTail.insert(_inTail.end(), payload + offset, payload + offset + room);
    offset += room;
    if (_inTail.size() == kMaxDataBytes) _inQueue.push_back(std::exchange(_inTail, {}));
  }
}

std::optional<std::vector<uint8_t>> Stream::takeChunk() {
  if (!_inQueue.empty()) {
    std::vector<uint8_t> chunk = std::move(_inQueue.front());
    _inQueue.pop_front();
    return chunk;
  }
  if (_inTail.empty()) return std::nullopt;
  return std::exchange(_inTail, {});
}

void Stream::clearIncoming() {
  _inQueue.clear();
  _inTail = {};
}

void Stream::grant() {
  const uint64_t unread = _readTotal - _granted;
  if (unread == 0 || _inEnded) return;
  if (unread < kMaxDataBytes && (!_inQueue.empty() || !_inTail.empty())) return;
  _granted += unread;
  sendControl(encodeCredit(number, static_cast<uint32_t>(unread)));
}

void Stream::stop() {
  if (_readClosed || _failure) return;
  _readClosed = true;
  for (auto& read : std::exchange(_reads, {})) finishRead(std::move(read), ChannelRead{{}, true, std::nullopt});
  if (_stopSent) return;
  clearIncoming();
  if (_inEnded) return;
  _stopSent = true;
  if (_unnamed) {
    _stopHeld = true;
    return;
  }
  sendControl(encodeEnvelope(EnvelopeType::Stop, number));
}

void Stream::named() {
  _unnamed = false;
  if (std::exchange(_stopHeld, false) && !_failure) sendControl(encodeEnvelope(EnvelopeType::Stop, number));
}

void Stream::sendControl(std::vector<uint8_t> bytes) {
  if (const auto link = _link.lock()) link->scheduler().binary(std::move(bytes));
}

} // namespace nitrodebugger::wire

#endif

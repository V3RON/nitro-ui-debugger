// A reply that carries blobs: one channel each, for the JS and the native APIs.
#pragma once

#include "BlobSink.hpp"
#include "core/Json.hpp"

#include <cstddef>
#include <string>
#include <utility>
#include <vector>

namespace nitrodebugger {

/** The channels opened for one reply, which are reset again unless their blobs are sent. */
class ReplyChannels {
public:
  ReplyChannels() = default;
  ~ReplyChannels() {
    for (const auto& channel : _channels) {
      if (channel.abort) channel.abort(); // a destructor must not throw
    }
  }

  ReplyChannels(const ReplyChannels&) = delete;
  ReplyChannels& operator=(const ReplyChannels&) = delete;

  bool open(BlobSink& sink, const Request& request, size_t count) {
    _channels.reserve(count);
    while (_channels.size() < count) {
      auto channel = sink.open(request);
      if (!channel) return false;
      _channels.push_back(std::move(*channel));
    }
    return true;
  }

  std::vector<std::string> ids() const {
    std::vector<std::string> ids;
    for (const auto& channel : _channels) ids.push_back(channel.id);
    return ids;
  }

  /** Writes one blob into each channel. The reply naming them must follow. */
  void send(std::vector<std::vector<uint8_t>> blobs) {
    for (size_t i = 0; i < _channels.size(); i++) _channels[i].send(std::move(blobs[i]));
    _channels.clear();
  }

private:
  std::vector<BlobChannel> _channels;
};

/**
 * Whether a reply with `json` and `blobs` channels is under the message limit. Asked before any channel
 * is open, so the widest number and channel ids stand in for the request's id, which the core keeps, and
 * for the ids to come.
 */
inline bool replyFits(const std::string& json, size_t blobs) {
  const Result widest = Result::success(json, std::vector<std::string>(blobs, std::string(32, '0')));
  return json::response("-9223372036854775808", widest).size() <= kMaxMessageBytes;
}

} // namespace nitrodebugger

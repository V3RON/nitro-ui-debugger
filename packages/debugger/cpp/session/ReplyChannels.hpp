#pragma once

#include "BlobSink.hpp"
#include "core/Json.hpp"

#include <cstddef>
#include <string>
#include <utility>
#include <vector>

namespace nitrodebugger {

class ReplyChannels {
public:
  ReplyChannels() = default;
  ~ReplyChannels() {
    for (const auto& channel : _channels) {
      if (channel.abort) channel.abort();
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

  void send(std::vector<std::vector<uint8_t>> blobs) {
    for (size_t i = 0; i < _channels.size(); i++) _channels[i].send(std::move(blobs[i]));
    _channels.clear();
  }

private:
  std::vector<BlobChannel> _channels;
};

inline bool replyFits(const std::string& json, size_t blobs) {
  const Result widest = Result::success(json, std::vector<std::string>(blobs, std::string(32, '0')));
  return json::response("-9223372036854775808", widest).size() <= kMaxMessageBytes;
}

}

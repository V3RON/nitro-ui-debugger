#pragma once

#include "core/Types.hpp"

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace nitrodebugger {

class Core;

struct BlobChannel {
  std::string id;
  std::function<void(std::vector<uint8_t> bytes)> send;
  std::function<void()> abort;
};

class BlobSink {
public:
  virtual ~BlobSink() = default;

  virtual std::optional<BlobChannel> open(const Request& request) = 0;
};

template <typename Opener>
class ChannelBlobSink final : public BlobSink {
public:
  explicit ChannelBlobSink(Opener& opener) : _opener(opener) {}

  std::optional<BlobChannel> open(const Request& request) override {
    const auto channel = _opener.openChannel(request);
    if (!channel) return std::nullopt;
    return BlobChannel{channel->id(),
                       [channel](std::vector<uint8_t> bytes) {
                         channel->write(std::move(bytes));
                         channel->end();
                         channel->stop();
                       },
                       [channel] { channel->abort(); }};
  }

private:
  Opener& _opener;
};

std::shared_ptr<BlobSink> makeBlobSink(Core& core);

}

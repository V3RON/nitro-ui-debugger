// Where the bytes of a JS `sendBlob` go: one link channel per blob (SPEC §5.4, D-9).
//
// A device opens channels only in reply to a tool's request (§5.5), so a channel
// is opened for a request, and written only once every channel of the reply is
// open and the reply is going out. A channel no reply will name is reset.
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

/** A channel opened for one reply. Neither function blocks. */
struct BlobChannel {
  /** What the reply lists in `channels[]`. */
  std::string id;
  /** Sends all of the bytes and ends the channel. The reply naming it follows. */
  std::function<void(std::vector<uint8_t> bytes)> send;
  /** Resets the channel: no reply is going to name it. */
  std::function<void()> abort;
};

class BlobSink {
public:
  virtual ~BlobSink() = default;

  /**
   * Opens a channel for the reply to `request`, on the socket that request came
   * from and no other. nullopt if there is none: that socket is gone, the request
   * did not come from one, or too many channels are open.
   *
   * Called on the JS thread, so it must not block, and the channel's OPEN must be
   * queued ahead of any message sent after it returns.
   */
  virtual std::optional<BlobChannel> open(const Request& request) = 0;
};

/**
 * The sink over anything whose `openChannel(request)` returns a link channel
 * (`id`, `write`, `end`, `stop`, `abort`) or null. `opener` must outlive the sink.
 */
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
                         // A blob is never read back: without this its slot would wait for the reader.
                         channel->stop();
                       },
                       [channel] { channel->abort(); }};
  }

private:
  Opener& _opener;
};

/** The sink of the app's sessions; null while there is none, which makes `sendBlob` throw. */
std::shared_ptr<BlobSink> makeBlobSink(Core& core);

} // namespace nitrodebugger

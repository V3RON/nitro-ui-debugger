// Where the bytes of a JS `sendBlob` go: one link channel per blob (SPEC §5.4, D-9).
#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger {

class Core;

class BlobSink {
public:
  virtual ~BlobSink() = default;

  /**
   * Opens a channel on the current connection, sends all of `bytes` into it and
   * ends it. Returns the channel id for the reply's `channels[]`, or nullopt if
   * no channel can be opened.
   *
   * Called on the JS thread just before the reply, so it must not block, and the
   * channel's OPEN must be queued ahead of any message sent after it returns.
   */
  virtual std::optional<std::string> open(std::vector<uint8_t> bytes) = 0;
};

/** The sink of the app's sessions; null while there is none, which makes `sendBlob` throw. */
std::shared_ptr<BlobSink> makeBlobSink(Core& core);

} // namespace nitrodebugger

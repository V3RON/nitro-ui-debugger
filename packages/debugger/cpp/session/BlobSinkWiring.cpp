#include "core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "BlobSink.hpp"

#include "core/Channel.hpp"
#include "core/Core.hpp"

namespace nitrodebugger {

// The only place that connects JS `sendBlob` to the link. A core without a link opens no channel.
std::shared_ptr<BlobSink> makeBlobSink(Core& core) {
  return std::make_shared<ChannelBlobSink<Core>>(core);
}

} // namespace nitrodebugger

#endif

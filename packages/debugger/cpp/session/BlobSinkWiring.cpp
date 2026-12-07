#include "core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "BlobSink.hpp"

namespace nitrodebugger {

// WIRING(T4): the only place that connects JS `sendBlob` to the link. Once the
// core has `openChannel(const Request&)`, include "core/Channel.hpp" and
// "core/Core.hpp", name the parameter `core` and return
// `std::make_shared<ChannelBlobSink<Core>>(core)`. Until then there are no
// channels and `sendBlob` throws.
std::shared_ptr<BlobSink> makeBlobSink(Core& /* core */) {
  return nullptr;
}

} // namespace nitrodebugger

#endif

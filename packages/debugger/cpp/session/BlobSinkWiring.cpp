#include "core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "BlobSink.hpp"

namespace nitrodebugger {

// WIRING(T4): the only place that connects JS `sendBlob` to the link. Return a
// BlobSink whose `open` hands the bytes to the link's blob helper on `core` and
// returns the channel id. Until then there are no channels and `sendBlob` throws.
std::shared_ptr<BlobSink> makeBlobSink(Core& /* core */) {
  return nullptr;
}

} // namespace nitrodebugger

#endif

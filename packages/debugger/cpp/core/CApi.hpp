// `nitro_debug_api_v1` (SPEC §8.1), the C face of the core.
#pragma once

#include <NitroDebugger/nitro_debug.h>

namespace nitrodebugger {

class Core;

/**
 * Points the C ABI at another core. Null means Core::shared().
 *
 * A test seam, compiled into the app on purpose (as are RoutingThread::wake and
 * waitIdle): it costs one atomic load per ABI call.
 */
void setCApiCore(Core* core);

} // namespace nitrodebugger

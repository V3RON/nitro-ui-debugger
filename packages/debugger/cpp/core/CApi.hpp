// `nitro_debug_api_v1` (SPEC §8.1), the C face of the core.
#pragma once

#include <NitroDebugger/nitro_debug.h>

namespace nitrodebugger {

class Core;

/** Points the C ABI at another core, for host tests. Null means Core::shared(). */
void setCApiCore(Core* core);

} // namespace nitrodebugger

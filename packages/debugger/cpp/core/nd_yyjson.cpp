// yyjson is compiled as C++, so that it gets the same defines as the rest of the
// core: SwiftPM passes DEBUG through the module's C++ settings only.
#include "nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "NdYyjson.hpp"

#include "vendor/yyjson/yyjson_impl.h"

#endif

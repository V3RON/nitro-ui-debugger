// ThirdPartySample's optional use of nitro-ui-debugger: the `Sample` domain, if the app has the
// debugger, and nothing otherwise. No link-time or package dependency on it.
#pragma once

#include <ThirdPartySample/nitro_debug.h>

/** Looks the debugger up and registers `Sample`. Only the first call in a process does anything. */
extern "C" void third_party_sample_bind(void);

namespace thirdpartysample {

/** The debugger's table, or null if this process has no debugger. */
const nd_api_v1* findDebuggerApi();

/**
 * Registers `Sample` on `api`, which must outlive the process. False, with nothing registered, if
 * `api` is null or too old for what the module uses, or the name is taken.
 */
bool bindSample(const nd_api_v1* api);

} // namespace thirdpartysample

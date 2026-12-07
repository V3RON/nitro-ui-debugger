#pragma once

#include <ThirdPartySample/nitro_debug.h>

extern "C" void third_party_sample_bind(void);

namespace thirdpartysample {

const nd_api_v1* findDebuggerApi();

bool bindSample(const nd_api_v1* api);

}

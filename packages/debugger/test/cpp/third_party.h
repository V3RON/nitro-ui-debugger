#ifndef THIRD_PARTY_H
#define THIRD_PARTY_H

#include <NitroDebugger/nitro_debug.h>

#ifdef __cplusplus
extern "C" {
#endif

const nd_api_v1* third_party_bind(void);
int third_party_finds(const char* symbol);

#ifdef __cplusplus
}
#endif

#endif

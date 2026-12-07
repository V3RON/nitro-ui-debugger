/* A third-party module written in C99 that binds optionally (SPEC §8.2). */
#ifndef THIRD_PARTY_H
#define THIRD_PARTY_H

#include <NitroDebugger/nitro_debug.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Returns the table found through dlsym, or NULL. */
const nd_api_v1* third_party_bind(void);
/* 1 if a symbol of this name can be found. */
int third_party_finds(const char* symbol);

#ifdef __cplusplus
}
#endif

#endif

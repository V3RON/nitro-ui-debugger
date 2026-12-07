// The C face of cpp/api/NativeApi for the Swift API (ios/NitroDebug.swift), and for nothing else:
// libraries use `NitroDebug`, or nitro_debug.h. In Release every function does nothing.
#ifndef NITRO_DEBUGGER_NATIVE_H
#define NITRO_DEBUGGER_NATIVE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*ndn_handler_fn)(void* user, const char* method, const char* params_json, uint64_t reply);
typedef void (*ndn_enabled_fn)(void* user, bool enabled);
/** Frees a `user` once nothing can call it again. */
typedef void (*ndn_release_fn)(void* user);

/** `user` belongs to this function from the call on, also when it returns false. */
bool ndn_register_domain(const char* domain, ndn_handler_fn handler, void* user, ndn_release_fn release);
bool ndn_unregister_domain(const char* domain);
/** `params_json` may be NULL. */
void ndn_emit(const char* domain, const char* event, const char* params_json);
bool ndn_is_enabled(const char* domain);
/** A NULL `listener` removes it; `user` and `release` are then ignored. */
void ndn_set_enabled_listener(const char* domain, ndn_enabled_fn listener, void* user, ndn_release_fn release);

int32_t ndn_reply_add_blob(uint64_t reply, const void* bytes, size_t size);
void ndn_reply_success(uint64_t reply, const char* result_json);
void ndn_reply_failure(uint64_t reply, const char* message);

#ifdef __cplusplus
}
#endif

#endif

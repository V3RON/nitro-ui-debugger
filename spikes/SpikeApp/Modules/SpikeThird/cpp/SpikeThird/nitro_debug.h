// Spike of the C ABI a third-party module vendors to reach the debugger at runtime.
// The debugger exports `nitro_debug_api_v1`; a module finds it with
// dlsym(RTLD_DEFAULT, "nitro_debug_api_v1") and does nothing when it returns NULL.
#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*nd_reply_fn)(void* reply_ctx, const char* result_json, const char* error_message);
typedef void (*nd_handler_fn)(void* user, const char* method, const char* params_json, nd_reply_fn reply, void* reply_ctx);
typedef void (*nd_listener_fn)(void* user, const char* event, const char* params_json);
typedef void (*nd_result_fn)(void* user, const char* result_json, const char* error_message);

typedef struct nd_api_v1 {
  uint32_t version; // 1
  uint32_t size;    // sizeof(nd_api_v1), so later versions can append fields
  // Serve `<domain>.*` requests. Returns 0 on success, -1 if the name is taken.
  int (*register_domain)(const char* domain, nd_handler_fn handler, void* user);
  // Send an event to tools.
  void (*emit)(const char* domain, const char* event, const char* params_json);
  // Listen for an event, e.g. "Hub.broadcast". Returns a subscription id.
  int (*subscribe)(const char* event, nd_listener_fn listener, void* user);
  // Call a method on another domain: one on this device, or the hub's, or a tool's.
  void (*call)(const char* method, const char* params_json, nd_result_fn on_result, void* user);
} nd_api_v1;

typedef const nd_api_v1* (*nd_api_v1_getter)(void);

#ifdef __cplusplus
}
#endif

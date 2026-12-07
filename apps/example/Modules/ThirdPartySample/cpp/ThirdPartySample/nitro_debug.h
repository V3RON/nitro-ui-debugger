/*
 * Vendored copy of nitro-ui-debugger's C header, ABI version 1 (`nitro_debug_api_v1`).
 * Source: packages/debugger/cpp/NitroDebugger/nitro_debug.h. Don't edit it here; copy it again to update.
 * Everything below this comment is the original, byte for byte (test/run.sh checks it).
 */
/*
 * nitro_debug.h: the C ABI of nitro-ui-debugger, version 1.
 *
 * A third-party module copies this file into its own sources and looks the entry
 * point up at runtime. It needs no link-time or package dependency:
 *
 *   void* symbol = dlsym(RTLD_DEFAULT, "nitro_debug_api_v1");
 *   if (symbol) {
 *     const nd_api_v1* api = ((nd_api_v1_getter)symbol)();
 *     api->register_domain("MyLib", handler, NULL);
 *   }
 *
 * The symbol is absent in Release builds and in apps without the debugger.
 *
 * CONTRACT
 *
 * Strings
 *   - NUL-terminated UTF-8. JSON arguments must be valid JSON.
 *   - Every pointer passed to a callback is valid only during that call.
 *
 * Replies
 *   - `reply` must be called exactly once, from any thread, synchronously or
 *     later. `reply_ctx` is valid until then.
 *   - Pass `result_json` (NULL means `null`) on success, or `error_message` on
 *     failure. The error code is `Internal`, unless the message starts with
 *     `TargetUnavailable: `, `MethodNotFound: `, `InvalidParams: `,
 *     `Timeout: ` or `Internal: `.
 *
 * Threads
 *   - Handlers, listeners, enabled listeners and `on_result` run on the core's
 *     routing thread and must not block it. UI work hops to the main thread.
 *   - The functions of the table may be called from any thread.
 *
 * Lifetime
 *   - `user` pointers must outlive their registration or subscription. The
 *     `user` of `call` must live until `on_result` has run.
 *   - When `unregister_domain`, `unsubscribe` or `set_enabled_listener`
 *     returns, the callback it removed is not running on another thread and
 *     will not run again. Because it waits for a running callback, do not hold
 *     a lock around it that the callback also takes.
 *   - `unregister_domain` does not remove the domain's enabled listener. Remove
 *     it with `set_enabled_listener(domain, NULL, NULL)` before freeing its
 *     `user`.
 *
 * Delivery
 *   - `emit` while disconnected drops the event; events are best effort.
 *   - `call` to a domain on this device needs no connection. Any other `call`
 *     while disconnected completes with an error at once.
 *   - A `call` without a reply fails with `Timeout` after 10 s.
 *   - `on_result` runs exactly once. On success `error_message` is NULL; on
 *     failure `result_json` is NULL and `error_message` is `<Code>: <text>`.
 *
 * Enabling
 *   - Tools enable domains by name, whether or not they are registered yet.
 *   - A closed socket disables every domain. The hub enables them again after
 *     it reconnects.
 *
 * Versions
 *   - Fields are only ever appended. Check `api->size` before using a field
 *     added after v1.
 *   - A breaking change exports a new symbol, `nitro_debug_api_v2`, next to v1.
 */
#ifndef NITRO_DEBUG_H
#define NITRO_DEBUG_H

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
  uint32_t version; /* 1 */
  uint32_t size;    /* sizeof(nd_api_v1); later versions only append */

  /* Serve `<domain>.*` requests. `domain` is `[A-Z][A-Za-z0-9]*` with a vendor
   * prefix. Returns 0, or -1 if the name is taken, reserved or invalid.
   * `<domain>.enable` and `<domain>.disable` never reach the handler. */
  int (*register_domain)(const char* domain, nd_handler_fn handler, void* user);

  /* Send the event `<domain>.<event>` to tools. `params_json` may be NULL. */
  void (*emit)(const char* domain, const char* event, const char* params_json);

  /* Listen for an event sent to this device, e.g. one a tool sends. Returns a
   * subscription id greater than 0, or -1 if the arguments are invalid, which
   * includes an event not of the form `<Domain>.<event>`. */
  int (*subscribe)(const char* event, nd_listener_fn listener, void* user);

  /* Call `<Domain>.<method>` on this device, on the hub or on a tool.
   * `params_json` and `on_result` may be NULL. A name not of that form fails
   * with `MethodNotFound`. */
  void (*call)(const char* method, const char* params_json, nd_result_fn on_result, void* user);

  /* Returns 0, or -1 if not registered. */
  int (*unregister_domain)(const char* domain);

  /* Returns 0, or -1 if there is no such subscription. */
  int (*unsubscribe)(int subscription);

  /* Returns 1 if any tool enabled the domain, otherwise 0. */
  int (*is_enabled)(const char* domain);

  /* Sets the one listener told when `domain` becomes enabled (1) or disabled
   * (0). If the domain is already enabled, it is also told 1 soon after, on the
   * routing thread. A NULL `fn` removes the listener. */
  void (*set_enabled_listener)(const char* domain, void (*fn)(void* user, int enabled), void* user);
} nd_api_v1;

typedef const nd_api_v1* (*nd_api_v1_getter)(void);

/* Exported by nitro-ui-debugger. */
const nd_api_v1* nitro_debug_api_v1(void);

#ifdef __cplusplus
}
#endif

#endif /* NITRO_DEBUG_H */

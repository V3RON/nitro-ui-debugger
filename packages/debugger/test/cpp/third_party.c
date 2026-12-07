#if defined(__linux__)
#define _GNU_SOURCE /* RTLD_DEFAULT */
#endif

#include "third_party.h"

#include <dlfcn.h>
#include <string.h>

static void handler(void* user, const char* method, const char* params_json, nd_reply_fn reply, void* reply_ctx) {
  (void)user;
  if (strcmp(method, "AcmeSample.ping") == 0) {
    reply(reply_ctx, "{\"pong\":true}", NULL);
  } else if (strcmp(method, "AcmeSample.echo") == 0) {
    reply(reply_ctx, params_json, NULL);
  } else {
    reply(reply_ctx, NULL, "MethodNotFound: no such method");
  }
}

const nd_api_v1* third_party_bind(void) {
  void* symbol = dlsym(RTLD_DEFAULT, "nitro_debug_api_v1");
  nd_api_v1_getter getter;
  const nd_api_v1* api;
  if (symbol == NULL) return NULL;
  memcpy(&getter, &symbol, sizeof(getter)); /* C99 has no object-to-function cast */
  api = getter();
  if (api->register_domain("AcmeSample", handler, NULL) != 0) return NULL;
  return api;
}

int third_party_finds(const char* symbol) {
  return dlsym(RTLD_DEFAULT, symbol) != NULL ? 1 : 0;
}

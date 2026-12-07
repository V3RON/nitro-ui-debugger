#include "NitroDebuggerNative.h"

#include "core/nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "api/NativeApi.hpp"

#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace {

using nitrodebugger::NativeApi;

/** Shares `user` between the copies of a callback, and releases it with the last one. */
std::shared_ptr<void> owned(void* user, ndn_release_fn release) {
  return std::shared_ptr<void>(user, release);
}

} // namespace

bool ndn_register_domain(const char* domain, ndn_handler_fn handler, void* user, ndn_release_fn release) {
  auto context = owned(user, release);
  return NativeApi::shared().registerDomain(
      domain, [handler, context = std::move(context)](const std::string& method, const std::string& params, uint64_t reply) {
        handler(context.get(), method.c_str(), params.c_str(), reply);
      });
}

bool ndn_unregister_domain(const char* domain) {
  return NativeApi::shared().unregisterDomain(domain);
}

void ndn_emit(const char* domain, const char* event, const char* params) {
  NativeApi::shared().emit(domain, event, params != nullptr ? std::optional<std::string>(params) : std::nullopt);
}

bool ndn_is_enabled(const char* domain) {
  return NativeApi::shared().isEnabled(domain);
}

void ndn_set_enabled_listener(const char* domain, ndn_enabled_fn listener, void* user, ndn_release_fn release) {
  if (listener == nullptr) return NativeApi::shared().setEnabledListener(domain, {});
  NativeApi::shared().setEnabledListener(
      domain, [listener, context = owned(user, release)](bool enabled) { listener(context.get(), enabled); });
}

int32_t ndn_reply_add_blob(uint64_t reply, const void* bytes, size_t size) {
  const auto* data = static_cast<const uint8_t*>(bytes);
  return NativeApi::shared().addBlob(reply, std::vector<uint8_t>(data, data + size));
}

void ndn_reply_success(uint64_t reply, const char* result) {
  NativeApi::shared().succeed(reply, result);
}

void ndn_reply_failure(uint64_t reply, const char* message) {
  NativeApi::shared().fail(reply, message);
}

#else

// Release: the API compiles and does nothing.
bool ndn_register_domain(const char*, ndn_handler_fn, void* user, ndn_release_fn release) {
  release(user);
  return false;
}
bool ndn_unregister_domain(const char*) { return false; }
void ndn_emit(const char*, const char*, const char*) {}
bool ndn_is_enabled(const char*) { return false; }
void ndn_set_enabled_listener(const char*, ndn_enabled_fn listener, void* user, ndn_release_fn release) {
  if (listener != nullptr) release(user);
}
int32_t ndn_reply_add_blob(uint64_t, const void*, size_t) { return -1; }
void ndn_reply_success(uint64_t, const char*) {}
void ndn_reply_failure(uint64_t, const char*) {}

#endif

#include "nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "CApi.hpp"

#include "Core.hpp"

#include <atomic>
#include <map>
#include <mutex>

namespace nitrodebugger {
namespace {

std::atomic<Core*> testCore{nullptr};

Core& core() {
  Core* other = testCore.load();
  return other != nullptr ? *other : Core::shared();
}

/**
 * `reply_ctx` is a ticket into this table, not a pointer, so a module that
 * replies twice by mistake is ignored instead of touching freed memory.
 */
struct Replies {
  std::mutex mutex;
  std::map<uintptr_t, Responder> waiting;
  uintptr_t next = 1;

  static Replies& get() {
    static Replies* const instance = new Replies();
    return *instance;
  }

  void* add(Responder respond) {
    std::lock_guard lock(mutex);
    const uintptr_t ticket = next++;
    waiting.emplace(ticket, std::move(respond));
    return reinterpret_cast<void*>(ticket);
  }

  Responder take(void* context) {
    std::lock_guard lock(mutex);
    auto found = waiting.find(reinterpret_cast<uintptr_t>(context));
    if (found == waiting.end()) return {};
    Responder respond = std::move(found->second);
    waiting.erase(found);
    return respond;
  }
};

void reply(void* context, const char* result, const char* error) {
  const Responder respond = Replies::get().take(context);
  if (!respond) return;
  if (error != nullptr) return respond(Result::failureFromText(error));
  respond(Result::success(result != nullptr ? result : "null"));
}

std::optional<std::string> optionalString(const char* value) {
  if (value == nullptr) return std::nullopt;
  return std::string(value);
}

int registerDomain(const char* domain, nd_handler_fn handler, void* user) {
  if (domain == nullptr || handler == nullptr || isReservedDomainName(domain)) return -1;
  // SPEC-GAP: the v1 signature has no version, so C domains are version 1.
  const bool registered = core().registerDomain(domain, 1, [handler, user](const Request& request, Responder respond) {
    handler(user, request.method.c_str(), request.params.c_str(), reply, Replies::get().add(std::move(respond)));
  });
  return registered ? 0 : -1;
}

void emit(const char* domain, const char* event, const char* params) {
  if (domain == nullptr || event == nullptr) return;
  core().emit(domain, event, optionalString(params));
}

int subscribe(const char* event, nd_listener_fn listener, void* user) {
  if (event == nullptr || listener == nullptr) return -1;
  return core().subscribe(event, [listener, user](const std::string& name, const std::string& params) {
    listener(user, name.c_str(), params.c_str());
  });
}

void call(const char* method, const char* params, nd_result_fn onResult, void* user) {
  Completion completion;
  if (onResult != nullptr) {
    completion = [onResult, user](const Result& result) {
      if (result.ok()) return onResult(user, result.json.c_str(), nullptr);
      const std::string error = result.error->code + ": " + result.error->message;
      onResult(user, nullptr, error.c_str());
    };
  }
  core().call(method != nullptr ? method : "", optionalString(params), std::move(completion));
}

int unregisterDomain(const char* domain) {
  if (domain == nullptr || isReservedDomainName(domain)) return -1;
  return core().unregisterDomain(domain) ? 0 : -1;
}

int unsubscribe(int subscription) {
  return core().unsubscribe(subscription) ? 0 : -1;
}

int isEnabled(const char* domain) {
  return domain != nullptr && core().isEnabled(domain) ? 1 : 0;
}

void setEnabledListener(const char* domain, void (*function)(void* user, int enabled), void* user) {
  if (domain == nullptr || isReservedDomainName(domain)) return;
  EnabledListener listener;
  if (function != nullptr) listener = [function, user](bool enabled) { function(user, enabled ? 1 : 0); };
  core().setEnabledListener(domain, std::move(listener));
}

constexpr nd_api_v1 api = {
    1,
    sizeof(nd_api_v1),
    registerDomain,
    emit,
    subscribe,
    call,
    unregisterDomain,
    unsubscribe,
    isEnabled,
    setEnabledListener,
};

} // namespace

void setCApiCore(Core* other) {
  testCore.store(other);
}

} // namespace nitrodebugger

extern "C" __attribute__((visibility("default"), used)) const nd_api_v1* nitro_debug_api_v1(void) {
  return &nitrodebugger::api;
}

#endif

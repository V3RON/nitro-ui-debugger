// The portable half of the binding. +load can run before this image's C++ static initializers, so
// nothing here has a namespace-scope object that needs one.
#include "SampleBinding.hpp"

#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <dlfcn.h>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <utility>

#if defined(__ANDROID__)
#include <android/log.h>
#elif defined(__APPLE__)
#include <os/log.h>
#else
#include <cstdio>
#endif

namespace thirdpartysample {
namespace {

// SPEC-GAP: §5.3 asks third-party domains for a vendor prefix; the task names this one plainly `Sample`.
constexpr const char* kDomain = "Sample";
constexpr std::chrono::milliseconds kLaterDelay{200};
constexpr std::chrono::milliseconds kTickInterval{1000};

void log(const char* message) {
#if defined(__ANDROID__)
  __android_log_print(ANDROID_LOG_INFO, "ThirdPartySample", "%s", message);
#elif defined(__APPLE__)
  os_log(OS_LOG_DEFAULT, "ThirdPartySample: %{public}s", message);
#else
  std::fprintf(stderr, "ThirdPartySample: %s\n", message);
#endif
}

/**
 * Runs tasks later on a thread of its own, so no callback waits on the debugger's routing thread.
 * The thread starts with the first task: an app without the debugger never has it.
 * Never destroyed once started.
 */
class Timer {
public:
  void after(std::chrono::milliseconds delay, std::function<void()> task) {
    std::lock_guard lock(_mutex);
    _tasks.emplace(Clock::now() + delay, std::move(task));
    if (!_started) {
      std::thread([this] { run(); }).detach();
      _started = true;
    }
    _changed.notify_one();
  }

private:
  using Clock = std::chrono::steady_clock;

  void run() {
    std::unique_lock lock(_mutex);
    while (true) {
      if (_tasks.empty()) {
        _changed.wait(lock);
        continue;
      }
      const Clock::time_point due = _tasks.begin()->first;
      if (Clock::now() < due) {
        _changed.wait_until(lock, due);
        continue;
      }
      const std::function<void()> task = std::move(_tasks.begin()->second);
      _tasks.erase(_tasks.begin());
      lock.unlock();
      task();
      lock.lock();
    }
  }

  std::mutex _mutex;
  std::condition_variable _changed;
  std::multimap<Clock::time_point, std::function<void()>> _tasks;
  bool _started = false;
};

/** The `user` of every callback. It lives as long as the registration: the whole process. */
struct Sample {
  explicit Sample(const nd_api_v1* table) : api(table) {}

  const nd_api_v1* const api;
  Timer timer;
  std::mutex mutex;
  // Guarded by `mutex`.
  uint64_t epoch = 0; // changes with every enable and disable, which ends the ticks of earlier ones
  uint64_t ticks = 0; // sent so far
};

void scheduleTick(Sample* sample, uint64_t epoch) {
  sample->timer.after(kTickInterval, [sample, epoch] {
    // The enabled listener may still be queued behind other work on the routing thread.
    const bool enabled = sample->api->is_enabled(kDomain) != 0;
    uint64_t seq = 0;
    {
      std::lock_guard lock(sample->mutex);
      if (sample->epoch != epoch) return;
      if (enabled) seq = ++sample->ticks;
    }
    if (enabled) {
      const std::string params = "{\"seq\":" + std::to_string(seq) + "}";
      sample->api->emit(kDomain, "tick", params.c_str());
    }
    scheduleTick(sample, epoch);
  });
}

void onEnabled(void* user, int enabled) {
  auto* sample = static_cast<Sample*>(user);
  uint64_t epoch = 0;
  {
    std::lock_guard lock(sample->mutex);
    epoch = ++sample->epoch;
  }
  if (enabled != 0) scheduleTick(sample, epoch);
}

/** A request waiting for the hub. */
struct Pending {
  nd_reply_fn reply;
  void* context;
};

// Runs exactly once. Success has the hub's `{"now":…}` and no error; failure has `<Code>: <text>`,
// which `reply` takes as it is.
void onHubTime(void* user, const char* result, const char* error) {
  const std::unique_ptr<Pending> pending(static_cast<Pending*>(user));
  pending->reply(pending->context, result, error);
}

/** `head`, an open object, closed after the echoed params. */
std::string withEcho(const char* head, const char* params) {
  return std::string(head) + ",\"echo\":" + params + "}";
}

// `method` and `params` are only valid until this returns, so what is used later is copied.
void handle(void* user, const char* method, const char* params, nd_reply_fn reply, void* context) {
  auto* sample = static_cast<Sample*>(user);
  if (std::strcmp(method, "Sample.ping") == 0) {
    reply(context, withEcho("{\"pong\":true", params).c_str(), nullptr);
  } else if (std::strcmp(method, "Sample.later") == 0) {
    sample->timer.after(kLaterDelay, [reply, context, result = withEcho("{\"later\":true", params)] {
      reply(context, result.c_str(), nullptr);
    });
  } else if (std::strcmp(method, "Sample.hubTime") == 0) {
    sample->api->call("Hub.time", nullptr, onHubTime, new Pending{reply, context});
  } else {
    const std::string error = std::string("MethodNotFound: no method ") + method;
    reply(context, nullptr, error.c_str());
  }
}

/** Whether the table has every field this module calls. Later versions only append. */
bool isUsable(const nd_api_v1* api) {
  constexpr size_t needed = offsetof(nd_api_v1, set_enabled_listener) + sizeof(nd_api_v1::set_enabled_listener);
  return api != nullptr && api->version >= 1 && api->size >= needed;
}

} // namespace

const nd_api_v1* findDebuggerApi() {
  constexpr const char* name = "nitro_debug_api_v1";
  void* symbol = dlsym(RTLD_DEFAULT, name);
  if (symbol == nullptr) {
    // Every module of an app is linked into one image; look in the one this code is in.
    Dl_info info{};
    if (dladdr(reinterpret_cast<const void*>(&findDebuggerApi), &info) != 0 && info.dli_fname != nullptr) {
      if (void* image = dlopen(info.dli_fname, RTLD_NOW | RTLD_NOLOAD)) {
        symbol = dlsym(image, name);
        dlclose(image); // gives back the reference RTLD_NOLOAD took; the image stays loaded
      }
    }
  }
  if (symbol == nullptr) return nullptr;
  return reinterpret_cast<nd_api_v1_getter>(symbol)();
}

bool bindSample(const nd_api_v1* api) {
  if (!isUsable(api)) return false;
  auto sample = std::make_unique<Sample>(api);
  if (api->register_domain(kDomain, handle, sample.get()) != 0) return false;
  api->set_enabled_listener(kDomain, onEnabled, sample.release());
  return true;
}

} // namespace thirdpartysample

extern "C" void third_party_sample_bind(void) {
  static std::once_flag once;
  std::call_once(once, [] {
    const nd_api_v1* api = thirdpartysample::findDebuggerApi();
    if (api == nullptr) return; // an app without the debugger, or a Release build
    thirdpartysample::log(thirdpartysample::bindSample(api) ? "registered the Sample domain with the debugger"
                                                            : "the debugger did not accept the Sample domain");
  });
}

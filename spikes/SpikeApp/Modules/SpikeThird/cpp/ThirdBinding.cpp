// A third-party module that uses the debugger only if it is there.
// No link-time dependency: it looks the C entry point up at runtime.
#include <SpikeThird/nitro_debug.h>

#include <atomic>
#include <chrono>
#include <dlfcn.h>
#include <mutex>
#include <string>

#if defined(__ANDROID__)
#include <android/log.h>
#define THIRD_LOG(...) __android_log_print(ANDROID_LOG_INFO, "SPIKE", __VA_ARGS__)
#else
#include <os/log.h>
#define THIRD_LOG(fmt, value) os_log(OS_LOG_DEFAULT, "SPIKE " fmt, value)
#endif

namespace {
std::once_flag once;
const nd_api_v1* api = nullptr;
std::mutex reportMutex;
std::string report = "{}";
std::atomic<int> pings{0};
std::atomic<int> broadcasts{0};

long long nowMillis() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}

struct Pending {
  nd_reply_fn reply;
  void* ctx;
};

void handler(void*, const char* method, const char* params, nd_reply_fn reply, void* ctx) {
  std::string m = method;
  if (m == "ThirdParty.ping") {
    int n = ++pings;
    reply(ctx, ("{\"pong\":true,\"pings\":" + std::to_string(n) + "}").c_str(), nullptr);
  } else if (m == "ThirdParty.echo") {
    reply(ctx, params, nullptr);
  } else if (m == "ThirdParty.report") {
    std::lock_guard lock(reportMutex);
    reply(ctx, report.c_str(), nullptr);
  } else if (m == "ThirdParty.callLocal") {
    // Module-to-module call on the same device, through the debugger.
    api->call("HardParty.whoami", "{}", [](void* user, const char* result, const char* error) {
      auto* pending = static_cast<Pending*>(user);
      std::string wrapped = std::string("{\"viaLocalCall\":") + (result ? result : "null") + ",\"error\":" + (error ? "\"" + std::string(error) + "\"" : "null") + "}";
      pending->reply(pending->ctx, wrapped.c_str(), nullptr);
      delete pending;
    }, new Pending{reply, ctx});
  } else if (m == "ThirdParty.callHub") {
    // Device -> hub call; the reply arrives later on the socket thread.
    api->call("Hub.time", "{\"askedBy\":\"SpikeThird\"}", [](void* user, const char* result, const char* error) {
      auto* pending = static_cast<Pending*>(user);
      std::string wrapped = std::string("{\"hubSaid\":") + (result ? result : "null") + ",\"error\":" + (error ? error : "null") + "}";
      pending->reply(pending->ctx, wrapped.c_str(), nullptr);
      delete pending;
    }, new Pending{reply, ctx});
  } else {
    reply(ctx, nullptr, ("unknown method " + m).c_str());
  }
}

void onBroadcast(void*, const char* event, const char* params) {
  int n = ++broadcasts;
  std::string payload = "{\"count\":" + std::to_string(n) + ",\"received\":" + std::string(params) + "}";
  api->emit("ThirdParty", "gotBroadcast", payload.c_str());
}
} // namespace

extern "C" void spike_third_bind(const char* from);

extern "C" void spike_third_bind(const char* from) {
  std::call_once(once, [from] {
    void* viaDefault = dlsym(RTLD_DEFAULT, "nitro_debug_api_v1");
    // Fallback: look in the image this code is linked into (all modules share one binary).
    void* viaSelf = nullptr;
    Dl_info info{};
    std::string image = "?";
    if (dladdr(reinterpret_cast<void*>(&spike_third_bind), &info) != 0 && info.dli_fname != nullptr) {
      image = info.dli_fname;
      void* self = dlopen(info.dli_fname, RTLD_NOW | RTLD_NOLOAD);
      if (self != nullptr) viaSelf = dlsym(self, "nitro_debug_api_v1");
    }
    void* symbol = viaDefault != nullptr ? viaDefault : viaSelf;
    void* missing = dlsym(RTLD_DEFAULT, "nitro_debug_api_v999");
    std::string result = std::string("{\"boundFrom\":\"") + from + "\",\"at\":" + std::to_string(nowMillis()) +
                         ",\"foundViaRtldDefault\":" + (viaDefault ? "true" : "false") + ",\"foundViaOwnImage\":" + (viaSelf ? "true" : "false") +
                         ",\"image\":\"" + image.substr(image.find_last_of('/') + 1) + "\",\"foundV999\":" + (missing ? "true" : "false");
    if (symbol != nullptr) {
      api = reinterpret_cast<nd_api_v1_getter>(symbol)();
      int registered = api->register_domain("ThirdParty", handler, nullptr);
      int subscription = api->subscribe("Hub.broadcast", onBroadcast, nullptr);
      result += ",\"apiVersion\":" + std::to_string(api->version) + ",\"apiSize\":" + std::to_string(api->size) +
                ",\"registered\":" + std::to_string(registered) + ",\"subscription\":" + std::to_string(subscription);
    }
    result += "}";
    {
      std::lock_guard lock(reportMutex);
      report = result;
    }
    THIRD_LOG("%s", ("third bind " + result).c_str());
  });
}

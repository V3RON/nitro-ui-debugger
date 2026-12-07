// A third-party module linked against the debugger at build time (hard dependency).
#include <chrono>
#include <mutex>
#include <string>

// Declared here rather than included: the debugger's header search path is not public to other SwiftPM packages.
extern "C" {
typedef void (*nd_reply_fn)(void*, const char*, const char*);
typedef void (*nd_handler_fn)(void*, const char*, const char*, nd_reply_fn, void*);
typedef struct nd_api_v1 {
  unsigned version, size;
  int (*register_domain)(const char*, nd_handler_fn, void*);
  void* rest[3];
} nd_api_v1;
const nd_api_v1* nitro_debug_api_v1(void);
}

namespace {
std::once_flag once;
std::string report = "{}";
std::mutex mutex;

void handler(void*, const char* method, const char*, nd_reply_fn reply, void* ctx) {
  std::string m = method;
  if (m == "HardParty.whoami") return reply(ctx, "{\"module\":\"SpikeHard\",\"linkedAtBuildTime\":true}", nullptr);
  if (m == "HardParty.report") {
    std::lock_guard lock(mutex);
    return reply(ctx, report.c_str(), nullptr);
  }
  reply(ctx, nullptr, ("unknown method " + m).c_str());
}
} // namespace

extern "C" void spike_hard_bind(const char* from) {
  std::call_once(once, [from] {
    const nd_api_v1* api = nitro_debug_api_v1(); // resolved by the linker
    int registered = api->register_domain("HardParty", handler, nullptr);
    long long at = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    std::lock_guard lock(mutex);
    report = std::string("{\"boundFrom\":\"") + from + "\",\"at\":" + std::to_string(at) + ",\"registered\":" + std::to_string(registered) + "}";
  });
}

#if defined(__ANDROID__)
#include <jni.h>
extern "C" JNIEXPORT void JNICALL Java_com_margelo_nitro_app_spikehard_HardStartup_nativeBind(JNIEnv*, jclass) {
  spike_hard_bind("activityInitializer");
}
#endif

# Offer your native module to the debugger

Your native module can serve requests to debugging tools, send them events, listen for theirs, and call other modules, through a small C interface. You don't have to depend on `nitro-ui-debugger`: if an app doesn't have it, your module gets no answer and carries on.

The worked example is [`ThirdPartySample`](../apps/example/Modules/ThirdPartySample), a module that serves a domain on iOS and Android.

Serving data from JavaScript instead? See [Use the debugger in your app](README.md#serve-data-from-your-javascript).

## What you can count on

- **Debug builds only.** In Release, and in apps without the debugger, the entry point doesn't exist.
- **JSON only.** The C interface can't send or receive binary data.
- **1 MiB per message.** A larger reply becomes an `Internal` error, and a larger event is dropped.

## Bind to the debugger at runtime

This is the recommended way. Your module has no link-time or package dependency on the debugger.

### 1. Copy the header into your module

Copy [`nitro_debug.h`](../packages/debugger/cpp/NitroDebugger/nitro_debug.h) into your own sources, for example `cpp/<YourModule>/nitro_debug.h`, and don't edit its contents. The sample's [copy](../apps/example/Modules/ThirdPartySample/cpp/ThirdPartySample/nitro_debug.h) adds a comment saying where it came from.

### 2. Look up the entry point

From [`SampleBinding.cpp`](../apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp):

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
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
```

A null result is normal. Don't log it as an error.

### 3. Check the table before you use it

Later versions only add fields at the end. Check `version`, and check that `size` covers the last field you call:

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
/** Whether the table has every field this module calls. Later versions only append. */
bool isUsable(const nd_api_v1* api) {
  constexpr size_t needed = offsetof(nd_api_v1, set_enabled_listener) + sizeof(nd_api_v1::set_enabled_listener);
  return api != nullptr && api->version >= 1 && api->size >= needed;
}
```

A breaking change would export a new symbol, `nitro_debug_api_v2`, next to this one.

### 4. Register your domain, once per process

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
bool bindSample(const nd_api_v1* api) {
  if (!isUsable(api)) return false;
  auto sample = std::make_unique<Sample>(api);
  if (api->register_domain(kDomain, handle, sample.get()) != 0) return false;
  api->set_enabled_listener(kDomain, onEnabled, sample.release());
  return true;
}
```

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
extern "C" void third_party_sample_bind(void) {
  static std::once_flag once;
  std::call_once(once, [] {
    const nd_api_v1* api = thirdpartysample::findDebuggerApi();
    if (api == nullptr) return; // an app without the debugger, or a Release build
```

You can register before the debugger has connected, and before or after other modules. Your domain is announced to tools when there is a connection.

## Name your domain

A domain name is a capital letter followed by letters and digits. **Give it your vendor prefix**: `MMKVStorage`, not `Storage`. The sample's bare `Sample` is only because it's a sample.

Two modules, or a module and the app's JavaScript, can't share a name: `register_domain` returns `-1` for the second. It also returns `-1` for `Device`, `Target`, `Hub`, `Log`, `Network`, `ViewTree` and `Screenshot`. C domains are version 1.

## Start the binding on iOS

Call your binding from `+load`, which runs at app start without anything referring to your file. From [`SampleLoaderApple.mm`](../apps/example/Modules/ThirdPartySample/cpp/SampleLoaderApple.mm):

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleLoaderApple.mm -->
```objc
@interface ThirdPartySampleLoader : NSObject
@end

@implementation ThirdPartySampleLoader
+ (void)load {
  third_party_sample_bind();
}
@end
```

`+load` can run before your library's C++ static initializers. Don't use a namespace-scope object that needs one from this path.

If you add a `cpp/` folder to a module after building it once, SwiftPM may keep using the old manifest and not find your headers. Change the text of `Package.swift` and run `bunx nitro-ui prepare` again.

## Start the binding on Android

### 1. Declare an Activity initializer

In your module's [`package.json`](../apps/example/Modules/ThirdPartySample/package.json):

<!-- snippet: apps/example/Modules/ThirdPartySample/package.json -->
```json
  "nitroUI": {
    "android": {
      "activityInitializer": "com.margelo.nitro.app.thirdpartysample.ThirdPartySampleStartup"
    }
  }
```

### 2. Return at once unless the app is debuggable

Kotlin code ships in Release, so check the flag yourself. The initializer runs for every Activity, so bind once. From [`ThirdPartySampleStartup.kt`](../apps/example/Modules/ThirdPartySample/android/src/main/java/com/margelo/nitro/app/thirdpartysample/ThirdPartySampleStartup.kt):

<!-- snippet: apps/example/Modules/ThirdPartySample/android/src/main/java/com/margelo/nitro/app/thirdpartysample/ThirdPartySampleStartup.kt -->
```kotlin
  // Runs for every Activity; the binding is per process.
  override fun onCreate(activity: NitroActivity) {
    if (bound) return
    bound = true
    // The debugger exists only in debuggable builds; skip the lookup otherwise.
    if ((activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) == 0) return
    System.loadLibrary("NitroUIRuntime")
    nativeBind()
  }

  @JvmStatic private external fun nativeBind()
```

`System.loadLibrary("NitroUIRuntime")` must come before your first JNI call.

### 3. Add the JNI entry point

From [`SampleJni.cpp`](../apps/example/Modules/ThirdPartySample/cpp/SampleJni.cpp):

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleJni.cpp -->
```cpp
// Kept by android/nitro-ui.cmake, which names this symbol.
extern "C" JNIEXPORT void JNICALL
Java_com_margelo_nitro_app_thirdpartysample_ThirdPartySampleStartup_nativeBind(JNIEnv*, jclass) {
  third_party_sample_bind();
}
```

### 4. Keep the linker from dropping your code

Your module is a static library linked into `libNitroUIRuntime.so`. **The linker drops object files that nothing refers to.** Java finds JNI functions by name at runtime, and so does `dlsym`, which the linker can't see. Without this step your app crashes at startup with `UnsatisfiedLinkError`.

Add `android/nitro-ui.cmake` to your module and name **every JNI entry point** with `LINKER:--undefined=`. The sample's [`nitro-ui.cmake`](../apps/example/Modules/ThirdPartySample/android/nitro-ui.cmake):

<!-- snippet: apps/example/Modules/ThirdPartySample/android/nitro-ui.cmake -->
```cmake
target_link_options(NitroUIRuntime PRIVATE "LINKER:--undefined=Java_com_margelo_nitro_app_thirdpartysample_ThirdPartySampleStartup_nativeBind")
```

Name **anything reached only through `dlsym`** too. The debugger does this for its own entry point, next to its JNI functions, and only in Debug because its code doesn't exist in Release:

<!-- snippet: packages/debugger/android/nitro-ui.cmake -->
```cmake
foreach(symbol
    nitro_debug_api_v1
    Java_com_margelo_nitro_app_nitrodebugger_NativeCore_nativeStart
```

<!-- snippet: packages/debugger/android/nitro-ui.cmake -->
```cmake
  target_link_options(NitroUIRuntime PRIVATE "$<$<CONFIG:Debug>:LINKER:--undefined=${symbol}>")
endforeach()
```

A misspelled name is accepted silently. After a Debug build, take the library out of the APK and check that each symbol is in it. `llvm-nm` comes with the NDK, under `toolchains/llvm/prebuilt/<host>/bin/`.

```sh
unzip -o android/app/build/outputs/apk/debug/app-debug.apk 'lib/arm64-v8a/libNitroUIRuntime.so' -d /tmp/apk
llvm-nm -D --defined-only /tmp/apk/lib/arm64-v8a/libNitroUIRuntime.so | grep -e nativeBind -e nitro_debug_api_v1
```

## The functions

<!-- snippet: packages/debugger/cpp/NitroDebugger/nitro_debug.h -->
```c
typedef void (*nd_reply_fn)(void* reply_ctx, const char* result_json, const char* error_message);
typedef void (*nd_handler_fn)(void* user, const char* method, const char* params_json, nd_reply_fn reply, void* reply_ctx);
typedef void (*nd_listener_fn)(void* user, const char* event, const char* params_json);
typedef void (*nd_result_fn)(void* user, const char* result_json, const char* error_message);
```

| Function | What it does | Returns |
|---|---|---|
| `register_domain(domain, handler, user)` | Serves every `<domain>.*` request. | `0`, or `-1` if the name is taken, reserved or invalid. |
| `emit(domain, event, params_json)` | Sends `<domain>.<event>` to tools. `params_json` may be `NULL`. | nothing |
| `subscribe(event, listener, user)` | Listens for an event that a tool sends to this device, such as `AcmeStorage.refresh`. | An id above 0, or `-1`. |
| `call(method, params_json, on_result, user)` | Calls a method on this device, on the hub or on a tool. `params_json` and `on_result` may be `NULL`. | nothing |
| `unregister_domain(domain)` | Stops serving a domain. | `0`, or `-1` if not registered. |
| `unsubscribe(id)` | Ends a subscription. | `0`, or `-1`. |
| `is_enabled(domain)` | Whether any tool wants this domain's events. | `1` or `0`. |
| `set_enabled_listener(domain, fn, user)` | Sets the one listener told when that changes. `NULL` removes it. | nothing |

## The rules

**Strings**
- NUL-terminated UTF-8. JSON you pass in must be valid JSON.
- **Every pointer given to your callback is valid only during that call.** Copy what you use later.
- `params_json` is the text `null` when the sender gave none.

**Replies**
- **Call `reply` exactly once** for every request, from any thread, at once or later. `reply_ctx` is valid until you do. A request you never answer times out for the caller.
- For success, pass `result_json` (`NULL` means `null`). For failure, pass `error_message`.
- The error code is `Internal`, unless the message starts with `TargetUnavailable: `, `MethodNotFound: `, `InvalidParams: `, `Timeout: ` or `Internal: `.
- `<domain>.enable` and `<domain>.disable` never reach your handler.

**Threads**
- Handlers, listeners, enabled listeners and `on_result` run on the debugger's **routing thread**. **Never block it**: every other request on the device waits behind you.
- **Don't call into your platform runtime (JNI or Objective-C) from that thread.** It isn't yours. Hand the work to a thread or queue you own, or to the main thread for UI work.
- You may call every function of the table from any thread.

**Lifetime**
- A `user` pointer must live as long as its registration or subscription. The `user` you give `call` must live until `on_result` has run.
- When `unregister_domain`, `unsubscribe` or `set_enabled_listener` returns, the callback it removed isn't running on another thread and won't run again. Because it waits for a running callback, don't hold a lock around it that the callback also takes.
- `unregister_domain` doesn't remove the domain's enabled listener. Remove that with `set_enabled_listener(domain, NULL, NULL)` before you free its `user`.

**Delivery**
- Events are best effort. `emit` while disconnected drops the event.
- `call` to a domain on this device needs no connection. Any other `call` while disconnected fails at once.
- A `call` with no reply fails with `Timeout` after 10 seconds.
- `on_result` runs exactly once. On success `error_message` is `NULL`. On failure `result_json` is `NULL` and `error_message` is `<Code>: <text>`.

**Enabling**
- Tools enable domains by name, even before you register. A listener set later is told `1` soon after.
- A closed connection disables every domain. The hub enables them again after the app reconnects.

## Hand work to your own thread

Copy what you need, post it to a thread of your own, and reply from there. [`AcmeStorageDebugging.cpp`](examples/third-party/cpp/AcmeStorageDebugging.cpp) is a complete domain written this way:

<!-- snippet: docs/examples/third-party/cpp/AcmeStorageDebugging.cpp -->
```cpp
// Runs on the debugger's routing thread: copy what you need, hand over, return.
void Debugging::handle(void* user, const char* method, const char*, nd_reply_fn reply, void* replyContext) {
  auto* self = static_cast<Debugging*>(user);
  if (std::strcmp(method, "AcmeStorage.keys") != 0) {
    const std::string error = std::string("MethodNotFound: no method ") + method;
    reply(replyContext, nullptr, error.c_str());
    return;
  }
  // `method` and `params` die when this returns. `reply` and `replyContext` live until you reply.
  self->_worker.post([self, reply, replyContext] {
    try {
      const std::string result = "{\"keys\":" + self->_readKeys() + "}";
      reply(replyContext, result.c_str(), nullptr);
    } catch (const std::exception& error) {
      reply(replyContext, nullptr, error.what());
    }
  });
}
```

On Android, a thread you create from C++ isn't attached to the Java VM. Attach it before it calls into Java, and detach it before it exits. Look up your classes earlier, in your `nativeBind`, where your app's class loader is available: your module can't define its own `JNI_OnLoad`, because all modules share one library.

## Send events only while a tool listens

Set an enabled listener, and stop your work when it says `0`. The sample ticks once a second while enabled:

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
void onEnabled(void* user, int enabled) {
  auto* sample = static_cast<Sample*>(user);
  uint64_t epoch = 0;
  {
    std::lock_guard lock(sample->mutex);
    epoch = ++sample->epoch;
  }
  if (enabled != 0) scheduleTick(sample, epoch);
}
```

For work that happens on demand, ask `is_enabled` first:

<!-- snippet: docs/examples/third-party/cpp/AcmeStorageDebugging.cpp -->
```cpp
void Debugging::onRefresh(void* user, const char*, const char*) {
  auto* self = static_cast<Debugging*>(user);
  self->_worker.post([self] {
    // Don't do the work when no tool is listening.
    if (self->_api->is_enabled(kDomain) == 0) return;
    const std::string params = "{\"keys\":" + self->_readKeys() + "}";
    self->_api->emit(kDomain, "changed", params.c_str());
  });
}
```

## Listen for events from tools

A tool can send an event to a device. Subscribe to it by its full name:

<!-- snippet: docs/examples/third-party/cpp/AcmeStorageDebugging.cpp -->
```cpp
  // Tools can send events to a device. This one asks for a fresh list.
  self->_subscription = api->subscribe("AcmeStorage.refresh", onRefresh, self.get());
```

`subscribe` doesn't see events that other modules on the same device `emit`; those go to tools only.

## Call a module, a tool or the hub

`call` takes `Domain.method`. A domain on this device is called directly, without the network. Anything else goes to the hub, which answers `Hub.*` itself and passes other domains to the tool that serves them. If no tool does, you get `TargetUnavailable`.

The sample passes a request's reply along until the hub answers:

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
// Runs exactly once. Success has the hub's `{"now":…}` and no error; failure has `<Code>: <text>`,
// which `reply` takes as it is.
void onHubTime(void* user, const char* result, const char* error) {
  const std::unique_ptr<Pending> pending(static_cast<Pending*>(user));
  pending->reply(pending->context, result, error);
}
```

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
    sample->api->call("Hub.time", nullptr, onHubTime, new Pending{reply, context});
```

You can't `enable` or `disable` a domain with `call`; only tools can.

## Remove what you registered

Most modules register once and keep it for the whole process. If yours can be torn down, remove your callbacks before you free their data:

<!-- snippet: docs/examples/third-party/cpp/AcmeStorageDebugging.cpp -->
```cpp
  // When these return, the callback they removed is not running and will not run again.
  _api->unsubscribe(_subscription);
  _api->unregister_domain(kDomain);
  // `_worker` goes next. It finishes what is queued, so every request still gets its reply.
```

Don't tear down from inside a debugger callback: waiting for your own thread there would block the routing thread.

## Swift and Kotlin modules

- **Swift:** add a small C target to your package that holds your copy of `nitro_debug.h`, and use it from Swift. The rules above apply unchanged.
- **Kotlin only:** you need a small JNI file in C or C++ that talks to the table, plus the `nitro-ui.cmake` lines above. There's no Kotlin wrapper.

## Link against the debugger instead (not recommended)

Your module can link the debugger directly:

- **iOS:** in your `Package.swift`, add `.package(path: "../app-nitrodebugger")` and make your C++ target depend on its `NitroDebugger` product. That path is a NitroUI CLI convention. Keep your own copy of `nitro_debug.h`; the debugger's isn't visible to your package.
- **Android:** add `target_link_libraries(<your library> NitroDebugger)` to your `android/nitro-ui.cmake`.

The costs: every app that uses your module must install the debugger, and `nitro_debug_api_v1` doesn't exist in Release, so you have to compile your calls out of Release builds or they won't link.

## Check your module

<!-- T10: confirm -->
Run your app with the debugger, then call your domain from a tool. The sample ships its own check, [`tools/check.ts`](../apps/example/Modules/ThirdPartySample/tools/check.ts), which is a good starting point for yours:

```sh
bun apps/example/Modules/ThirdPartySample/tools/check.ts --udid <simulator UDID>   # or: --avd <name>
```

You can test your binding on your Mac without a device, against the debugger's C++ core or against a table you fill in yourself, as the sample's [`test/`](../apps/example/Modules/ThirdPartySample/test) folder does.

| Problem | Likely cause |
|---|---|
| Android crashes at startup with `UnsatisfiedLinkError` | A JNI function is missing from `nitro-ui.cmake`, or misspelled there. |
| Your domain never shows up | The lookup returned null (a Release build, or no debugger), or `register_domain` returned `-1`. |
| Tools get `Timeout` | A path in your handler doesn't call `reply`, or something blocks the routing thread. |

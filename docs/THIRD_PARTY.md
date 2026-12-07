# Make your library debuggable

Your library serves a **domain**: a named group of requests and events, such as `AcmeCart.getItems` and `AcmeCart.changed`. Tools call it through the debugger's connection, so you ship no server of your own.

Serve it [from JavaScript](#from-javascript), or [from native code](#from-native-code) if your data lives there. Either way it works in Debug builds only.

**Name your domain** with a capital letter first, then letters and digits, and add your vendor prefix (`MMKVStorage`, not `Storage`). Each name has one owner per app. `Device`, `Target`, `Hub`, `Log`, `Network`, `ViewTree` and `Screenshot` are reserved.

## From JavaScript

The package isn't on npm, so keep your library in this repository's workspace and add `"nitro-ui-debugger": "workspace:*"` to its `peerDependencies`. The app also needs [the debugger installed](README.md), listed in its own `dependencies`: your library's dependency alone doesn't link the native code.

Put your debug code in its own entry, such as `acme-cart/debug`, and have apps load it with `if (__DEV__) require('acme-cart/debug')`. Apps that don't load it aren't affected, and Release bundles don't carry it.

The steps below come from [`cart-debug.ts`](examples/app/cart-debug.ts). Import the functions from `nitro-ui-debugger`:

<!-- snippet: docs/examples/app/cart-debug.ts -->
```ts
import { emit, registerDomain, sendBlob, setEnabledListener, type DomainHandler } from 'nitro-ui-debugger'
```

### 1. Write a handler

It gets the full method name and the params as JSON text, and returns the result as JSON text.

<!-- snippet: docs/examples/app/cart-debug.ts -->
```ts
// Serves every `AcmeCart.*` request. Takes JSON text, returns JSON text, and is synchronous.
const handle: DomainHandler = (method, params) => {
  if (method === 'AcmeCart.getItems') return snapshot()

  if (method === 'AcmeCart.setQuantity') {
    const { sku, quantity } = (JSON.parse(params) ?? {}) as Partial<CartItem>
    const item = items.find((entry) => entry.sku === sku)
    // The `InvalidParams: ` prefix picks the error code. Without one it is `Internal`.
    if (item === undefined || typeof quantity !== 'number') {
      throw new Error('InvalidParams: pass a known sku and a quantity')
    }
    item.quantity = quantity
    emit('AcmeCart', 'changed', snapshot())
    return '{}'
  }
```

### 2. Register it

A name can be registered once per JS runtime. A reload starts a new runtime, but a hot update can run your file again in the same one, where a second `registerDomain` throws. This registers once and always calls your newest code:

<!-- snippet: docs/examples/app/cart-debug.ts -->
```ts
// A hot update can run this module again in the same JS runtime, where a second `registerDomain`
// throws. Register once, and let the newest copy of the code answer.
const runtime = globalThis as { acmeCartHandler?: DomainHandler }
if (runtime.acmeCartHandler === undefined) {
  registerDomain('AcmeCart', (method, params) => runtime.acmeCartHandler!(method, params))
}
runtime.acmeCartHandler = handle
```

### 3. Call it

Import the file from an app, run the app, then from the repository root:

```sh
bun docs/examples/tool/cart-tool.ts
```

It prints the cart, two `changed` events and the exported CSV.

### Handler rules

- It's synchronous. It can't return a promise.
- Answer quickly. A tool gets `Timeout` after 5 seconds, including the time your JavaScript thread was busy with other work.
- Params are `null` when the tool sends none.
- To fail, throw. Start the message with `InvalidParams: `, `MethodNotFound: `, `TargetUnavailable: ` or `Timeout: ` to pick the code; otherwise it's `Internal`.
- A result over 1 MiB becomes an error. [Send large data as bytes](#send-bytes).
- `enable` and `disable` never reach your handler.

### Send events

`emit(domain, event, json)` sends `<domain>.<event>` to the tools that enabled your domain. The event is dropped if none did, the app is disconnected or the params are over 1 MiB. It throws for a bad domain or event name, or params that aren't JSON.

To know when someone is listening, set the domain's one listener:

<!-- snippet: docs/examples/app/cart-debug.ts -->
```ts
// Runs when the first tool enables `AcmeCart`, and when the last one disables it.
setEnabledListener('AcmeCart', (enabled) => {
  if (enabled) emit('AcmeCart', 'changed', snapshot())
})
```

### Send bytes

Inside a handler, `sendBlob(arrayBuffer)` attaches bytes to the reply and returns their index. Put `{ "channel": <index> }` where the tool should find them.

<!-- snippet: docs/examples/app/cart-debug.ts -->
```ts
  if (method === 'AcmeCart.export') {
    const csv = items.map((item) => `${item.sku},${item.quantity}`).join('\n')
    const bytes = new TextEncoder().encode(csv)
    // `slice` gives a buffer that holds these bytes and nothing else.
    const channel = sendBlob(bytes.slice().buffer)
    return JSON.stringify({ csv: { channel }, byteLength: bytes.length })
  }
```

`sendBlob` throws outside a handler, so events can't carry bytes. It copies the buffer, and one reply carries at most 64 blobs.

## From native code

A small C interface lets your module serve and call domains with no dependency on `nitro-ui-debugger`. In Release builds, and in apps without the debugger, the entry point doesn't exist and your module carries on.

It carries JSON only, no binary data, at most 1 MiB per message.

The worked example is [`ThirdPartySample`](../apps/example/Modules/ThirdPartySample), for iOS and Android.

### 1. Copy the header

Copy [`nitro_debug.h`](../packages/debugger/cpp/NitroDebugger/nitro_debug.h) into your module, for example `cpp/<YourModule>/nitro_debug.h`. Don't edit its declarations.

### 2. Look up the entry point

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

### 3. Check the table, then register

Later versions only add fields at the end. Check `version`, and check that `size` covers the last field you call:

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
/** Whether the table has every field this module calls. Later versions only append. */
bool isUsable(const nd_api_v1* api) {
  constexpr size_t needed = offsetof(nd_api_v1, set_enabled_listener) + sizeof(nd_api_v1::set_enabled_listener);
  return api != nullptr && api->version >= 1 && api->size >= needed;
}
```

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

Bind once per process:

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
extern "C" void third_party_sample_bind(void) {
  static std::once_flag once;
  std::call_once(once, [] {
    const nd_api_v1* api = thirdpartysample::findDebuggerApi();
    if (api == nullptr) return; // an app without the debugger, or a Release build
```

You can register before the debugger connects, in any order with other modules.

### 4. Start it on iOS

Call your binding from `+load`:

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

`+load` can run before your library's C++ static initializers, so don't rely on namespace-scope objects there.

If you add a `cpp/` folder to a module you've already built and SwiftPM can't find your headers, change the text of `Package.swift` and run `bunx nitro-ui prepare` again.

### 5. Start it on Android

Declare an Activity initializer in your module's `package.json`:

<!-- snippet: apps/example/Modules/ThirdPartySample/package.json -->
```json
  "nitroUI": {
    "android": {
      "activityInitializer": "com.margelo.nitro.app.thirdpartysample.ThirdPartySampleStartup"
    }
  }
```

It runs for every Activity, so bind once. Kotlin ships in Release too, so return unless the app is debuggable. Load the library before your first JNI call.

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

Add the JNI entry point:

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleJni.cpp -->
```cpp
// Kept by android/nitro-ui.cmake, which names this symbol.
extern "C" JNIEXPORT void JNICALL
Java_com_margelo_nitro_app_thirdpartysample_ThirdPartySampleStartup_nativeBind(JNIEnv*, jclass) {
  third_party_sample_bind();
}
```

**Then keep the linker from dropping it.** Your module is a static library inside `libNitroUIRuntime.so`, and the linker drops code that nothing refers to. Without this step your app crashes at startup with `UnsatisfiedLinkError`. In `android/nitro-ui.cmake`, name every JNI entry point, and anything reached only through `dlsym`, with `LINKER:--undefined=`:

<!-- snippet: apps/example/Modules/ThirdPartySample/android/nitro-ui.cmake -->
```cmake
target_link_options(NitroUIRuntime PRIVATE "LINKER:--undefined=Java_com_margelo_nitro_app_thirdpartysample_ThirdPartySampleStartup_nativeBind")
```

A misspelled name is accepted silently. After a Debug build, check that each of your symbols is in the library. `llvm-nm` is in the NDK, under `toolchains/llvm/prebuilt/<host>/bin/`. Set `APK` to the path `bunx nitro-ui android --build-only` prints.

```sh
unzip -o "$APK" 'lib/arm64-v8a/libNitroUIRuntime.so' -d /tmp/apk
llvm-nm -D --defined-only /tmp/apk/lib/arm64-v8a/libNitroUIRuntime.so | grep nativeBind
```

### Swift and Kotlin modules

- **Swift:** add a small C target to your package that holds your copy of the header, and use it from Swift.
- **Kotlin:** you need a small C or C++ JNI file that talks to the table. There's no Kotlin wrapper.

## C interface reference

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
| `subscribe(event, listener, user)` | Listens for an event a tool sends to this device. | An id above 0, or `-1`. |
| `call(method, params_json, on_result, user)` | Calls a method on this device, the hub or a tool. `params_json` and `on_result` may be `NULL`. | nothing |
| `unregister_domain(domain)` | Stops serving a domain. | `0`, or `-1`. |
| `unsubscribe(id)` | Ends a subscription. | `0`, or `-1`. |
| `is_enabled(domain)` | Whether any tool wants this domain's events. | `1` or `0`. |
| `set_enabled_listener(domain, fn, user)` | Sets the one listener told when that changes. `NULL` removes it. | nothing |

C domains are version 1.

### Rules

**Strings**

- NUL-terminated UTF-8. JSON you pass in must be valid.
- Every pointer given to your callback is valid only during that call. Copy what you use later.
- `params_json` is the text `null` when the sender gave none.

**Replies**

- Call `reply` exactly once for every request, from any thread, at once or later. `reply_ctx` is valid until you do. If you never reply, the caller times out.
- For success, pass `result_json` (`NULL` means `null`). For failure, pass `error_message`.
- The error code is `Internal`, unless the message starts with `TargetUnavailable: `, `MethodNotFound: `, `InvalidParams: `, `Timeout: ` or `Internal: `.
- `<domain>.enable` and `<domain>.disable` never reach your handler.

**Threads**

- Handlers, listeners, enabled listeners and `on_result` run on the debugger's routing thread. Never block it: every other request on the device waits behind you.
- Don't call into JNI or Objective-C from that thread. Hand the work to a thread or queue you own, or to the main thread for UI work.
- You may call every function of the table from any thread.

**Lifetime**

- A `user` pointer must live as long as its registration or subscription. The `user` you give `call` must live until `on_result` has run.
- When `unregister_domain`, `unsubscribe` or `set_enabled_listener` returns, the callback it removed isn't running on another thread and won't run again. It waits for a running callback, so don't hold a lock around it that the callback also takes.
- `unregister_domain` doesn't remove the domain's enabled listener. Remove it with `set_enabled_listener(domain, NULL, NULL)` before you free its `user`.

**Delivery**

- Events are best effort. `emit` while disconnected drops the event.
- `call` to a domain on this device needs no connection. Any other `call` while disconnected fails at once.
- A `call` with no reply fails with `Timeout` after 10 seconds.
- `on_result` runs exactly once. On success `error_message` is `NULL`. On failure `result_json` is `NULL` and `error_message` is `<Code>: <text>`.

**Enabling**

- Tools can enable your domain before you register it. A listener set later is told `1` soon after.
- A closed connection disables every domain. The hub enables them again after the app reconnects.

## Native recipes

[`AcmeStorageDebugging.cpp`](examples/third-party/cpp/AcmeStorageDebugging.cpp) is a complete domain to copy from. [`SampleBinding.cpp`](../apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp) shows the rest, including `on_result`.

### Reply from your own thread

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

On Android, attach a thread you create in C++ to the Java VM before it calls Java, and detach it before it exits. Look up your classes in `nativeBind`, where your app's class loader is available. Your module can't define `JNI_OnLoad`, because all modules share one library.

### Listen for a tool's event

Subscribe by the event's full name:

<!-- snippet: docs/examples/third-party/cpp/AcmeStorageDebugging.cpp -->
```cpp
  // Tools can send events to a device. This one asks for a fresh list.
  self->_subscription = api->subscribe("AcmeStorage.refresh", onRefresh, self.get());
```

`subscribe` doesn't see events that modules on the same device `emit`; those go to tools only.

To skip work while no tool listens, ask `is_enabled` first, or start and stop it from an enabled listener.

### Call a module, a tool or the hub

`call` takes `Domain.method`. A domain on this device is called directly. Anything else goes to the hub, which answers `Hub.*` itself and passes other domains to the tool that serves them; if none does, you get `TargetUnavailable`. You can't `enable` or `disable` a domain with `call`.

<!-- snippet: apps/example/Modules/ThirdPartySample/cpp/SampleBinding.cpp -->
```cpp
    sample->api->call("Hub.time", nullptr, onHubTime, new Pending{reply, context});
```

### Remove what you registered

Most modules register once for the whole process. If yours can be torn down, remove your callbacks before you free their data:

<!-- snippet: docs/examples/third-party/cpp/AcmeStorageDebugging.cpp -->
```cpp
  // When these return, the callback they removed is not running and will not run again.
  _api->unsubscribe(_subscription);
  _api->unregister_domain(kDomain);
  // `_worker` goes next. It finishes what is queued, so every request still gets its reply.
```

Don't tear down from inside a debugger callback: waiting for your own thread there blocks the routing thread.

## Check your library

Run an app with the debugger and call your domain [from a tool](PROTOCOL.md). The sample's [`tools/check.ts`](../apps/example/Modules/ThirdPartySample/tools/check.ts) is a starting point for your own check:

```sh
bun apps/example/Modules/ThirdPartySample/tools/check.ts --udid <simulator UDID>   # or: --avd <name>
```

The sample's [`test/`](../apps/example/Modules/ThirdPartySample/test) folder shows how to test a native binding on your Mac, without a device.

| Problem | Likely cause |
|---|---|
| Your domain never shows up | JavaScript: your debug entry isn't imported. Native: the lookup returned null, or `register_domain` returned `-1`. |
| `cannot register the domain "…"` | The name is invalid, reserved, taken or registered twice. |
| Tools get `TargetUnavailable` | The app is reloading or closed, or the domain name differs. |
| Tools get `Timeout` | The JavaScript thread is busy, the app is suspended, or a native path never calls `reply`. |
| Android crashes with `UnsatisfiedLinkError` | A JNI function is missing from `nitro-ui.cmake`, or misspelled there. |

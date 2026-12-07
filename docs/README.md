# Use the debugger in your app

`nitro-ui-debugger` gives each running NitroUI app one debugging connection that every tool shares. This page is for app authors: you add the package, register one plugin, and optionally serve your own data to tools.

Writing something else? See [Offer your native module to the debugger](THIRD_PARTY.md) or [Write a tool for the hub](PROTOCOL.md).

## Before you start

- A NitroUI 0.4.0 app, with `nitro-core` `1.0.0-alpha.nightly.137.gd4793c40b8b8`, and Bun 1.3.14.
- An iOS Simulator or an Android emulator. Physical devices are [untested](#known-limits).
- For Android, `adb` on the `PATH` of the terminal that runs the dev server.
- The package isn't published to npm. Your app has to be part of this repository's workspace, in `apps/<your app>`, as [`apps/example`](../apps/example) is.

## Add the debugger to your app

1. In your app's `package.json`, add `"nitro-ui-debugger": "workspace:*"` to `dependencies`.
2. Install, and let NitroUI link the native module:

   ```sh
   bun install                           # at the repository root
   cd apps/<your app>
   bunx nitro-ui prepare
   ```

3. Register the plugin in your app's `app.json`. Keep your other settings.

<!-- snippet: docs/examples/app/app.json -->
```json
{
  "name": "example",
  "bundler": {
    "plugins": [["nitro-ui-debugger/plugin", { "logFile": ".nitro/debugger-hub.log" }]]
  }
}
```

4. Rebuild the app. The debugger has native code, so a JavaScript reload isn't enough.

### Plugin options

All are optional.

| Option | Default | What it does |
|---|---|---|
| `port` | `9230` | The port the hub listens on. |
| `enabled` | `true` | `false` adds nothing to your bundle and starts no hub. |
| `logFile` | none | Also write the hub's log, including debug lines, to this file. A relative path starts at your app's folder. |

## Run your app and check the connection

Run these from your app's folder, in two terminals:

```sh
bunx nitro-ui start                      # terminal 1: the dev server
bunx nitro-ui ios --device <udid>        # terminal 2: or: bunx nitro-ui android --device <serial>
```

The dev server's terminal shows the hub starting and your app arriving:

```text
[nitro-ui-debugger] hub listening on port 9230
[nitro-ui-debugger] device iPhone 17 Pro (<device key>) connected: com.example.example on ios
```

The hub starts when the dev server builds its first bundle, not when the command starts.

To see the same from a tool's side, run this from the repository root:

```sh
bun docs/examples/tool/list-devices.ts
```

## What runs where

| Where | What | What it does |
|---|---|---|
| Your app | The native module | Opens the connection at app start, says which device it is, and answers native domains, even while JavaScript is busy. |
| Your app | A small script added to your entry | Tells the native module where the hub is, and ties your JavaScript domains to the current JS runtime. You don't import it. |
| The dev server (`nitro-ui start`) | The plugin and the hub | The hub keeps the list of devices and passes messages between devices and tools. |
| Your machine | Tools | Connect to `ws://127.0.0.1:9230/tool`. See [Write a tool](PROTOCOL.md). |

A **domain** is a named group of requests and events, such as `AcmeCart.getItems` and `AcmeCart.changed`. Native modules and your JavaScript can each serve domains.

The connection belongs to the app process, so it stays open when you reload JavaScript.

## Debug and Release builds

The debugger works in Debug builds only. You don't need to remove anything before a release.

| | Debug | Release |
|---|---|---|
| The plugin | Adds the debugger's script to your bundle; starts the hub in `nitro-ui start` | Does nothing |
| Native code | Compiled in | Not compiled |
| Android startup code | Runs | Returns at once, because the app isn't debuggable |
| `registerDomain`, `emit`, `setEnabledListener` | Work | Do nothing |
| `sendBlob` | Works inside a handler | Returns `-1` |

The package itself still ships in Release, because it's an ordinary dependency. So does the code of your own domains: it's app code, and it never gets called.

To keep your domains' code out of Release bundles too, load it only in development, as the example app does in `apps/example/src/index.tsx`:

<!-- snippet: apps/example/src/index.tsx -->
```ts
if (__DEV__) require('./debug/fixture')
```

## Simulators and emulators

**iOS Simulator:** nothing to set up.

**Android emulator:** the plugin runs `adb reverse tcp:9230 tcp:9230` for every device `adb` lists, including ones you start later. You see one line per device:

```text
[nitro-ui-debugger] adb reverse tcp:9230 for emulator-5554
```

Forwarding the dev server's own port is NitroUI's job; `nitro-ui android` does it.

**Several devices at once:** each gets its own device key, and tools can tell them apart by simulator UDID or AVD name. The exception is two running copies of one AVD, which report the same identity. The hub keeps both and adds `#2` to the second one's key.

## Cold starts and the saved hub URL

On its first launch, your app learns the hub's address from the dev server it loads JavaScript from: the same host, on the hub's port. The debugger saves that address on the device.

On later launches it connects right away, before your JavaScript runs. So tools see the app early, and see it even if JavaScript fails to load.

- If you change the port or move to another machine, the saved address is replaced once your JavaScript loads again.
- While the hub is unreachable, the app retries every 2 seconds. After a dev server restart, apps reconnect on their own.
- Only Debug builds save or use the address.

## Serve data from your JavaScript

Import the functions from `nitro-ui-debugger`, and import your file once from your app's entry, for example `import './debug/cart-debug'`.

The full example is [`cart-debug.ts`](examples/app/cart-debug.ts).

### Answer requests

A handler gets the full method name and the params as JSON text, and returns the result as JSON text.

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

- **The handler is synchronous.** It can't return a promise.
- **Answer quickly.** A tool gets `Timeout` after 5 seconds, which includes the time your JavaScript thread was busy with other work.
- **Name your domain** with a capital letter first, then only letters and digits, and add a prefix of your own (`AcmeCart`, not `Cart`). `Device`, `Target`, `Hub`, `Log`, `Network`, `ViewTree` and `Screenshot` are taken.
- **Params are `null`** when the tool sends none.
- **A result over 1 MiB** becomes an error. Send large data [as bytes](#send-bytes).
- `enable` and `disable` never reach your handler.

### Register once, even with hot reload

A name can be registered once per JS runtime. A **full reload** starts a new runtime, and registering there replaces the earlier handler. A **hot update** keeps the runtime: if it runs your file again, a second `registerDomain` throws. This keeps one registration and always calls your newest code:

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

### Send events

`emit(domain, event, json)` sends `<domain>.<event>` to the tools that enabled the domain on this device. If none did, or the app is disconnected, or the params are over 1 MiB, the event is dropped. It throws for params that aren't JSON.

To skip work while nobody listens, or to send the current state when a tool starts listening:

<!-- snippet: docs/examples/app/cart-debug.ts -->
```ts
// Runs when the first tool enables `AcmeCart`, and when the last one disables it.
setEnabledListener('AcmeCart', (enabled) => {
  if (enabled) emit('AcmeCart', 'changed', snapshot())
})
```

There's one listener per domain; setting another replaces it.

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

- `sendBlob` works only while one of your handlers runs. Anywhere else it throws, so you can't attach bytes to an event.
- The bytes are copied when you call it, so you can reuse the buffer.
- One reply carries at most 64 blobs.

### Try it

With the file imported and your app running, from the repository root:

```sh
bun docs/examples/tool/cart-tool.ts
```

It prints the cart, two `changed` events and the exported CSV.

## Troubleshooting

**Where to look.** The dev server's terminal (or your `logFile`) for the hub. For the app's side:

```sh
xcrun simctl spawn <udid> log stream --predicate 'subsystem == "nitro-ui-debugger"'   # iOS
adb logcat -s NitroDebugger                                                          # Android
```

| What you see | Why | What to do |
|---|---|---|
| No `hub listening` line | The plugin isn't registered, or no app has asked the dev server for a bundle yet. | Check `app.json`, start with `bunx nitro-ui start`, then open the app. |
| `cannot listen on port 9230, retrying every 2 s` | Another process, often a second dev server, has the port. | Stop it, or set `port` in the plugin options and rebuild the app. |
| The hub listens but no device connects | The app was built before you added the package, or it can't reach the hub. | Rebuild the app. Look for `cannot reach` in the app's log. |
| `[nitro-ui-debugger] the debugger did not start` in the app's console | The native module isn't in this build. | Run `bunx nitro-ui prepare` and rebuild. |
| `[nitro-ui-debugger] could not connect to the hub` in the app's console | The app didn't load from a dev server, so it has no address to derive. | Start the dev server and reload. A previously saved address is still used. |
| `adb not found: Android devices will not reach the hub` | `adb` isn't on the `PATH`. | Add it and restart the dev server. |
| `the debugger agent was not injected: the entry was not seen` | The plugin couldn't find your app's entry file in the build. | Check `entry` in `app.json`. |
| `refused a device: it speaks protocol …` | The installed app was built with a different version of the package. | Rebuild and reinstall the app. |
| A tool gets `TargetUnavailable` | The device or domain isn't there: the app is reloading, closed, or the name differs. | Wait for the domain to be announced, and check the spelling. |
| A tool gets `Timeout` from your JavaScript domain | Your handler, or something before it, kept the JavaScript thread busy for 5 seconds, or the system suspended the app. | Bring the app to the front; make the handler faster. |
| `cannot register the domain "…"` | The name is invalid, reserved, taken by a native module, or registered twice. | See [Register once](#register-once-even-with-hot-reload). |

## Security

The debugger has no authentication. The hub listens on all network interfaces, like the dev server, so a program on your local network can connect to `/tool` and talk to your apps. Web pages are refused unless they come from `localhost`. Use it on networks you trust, as you would the dev server.

## Known limits

- **Physical devices are untested.** Nothing here has been run on a real iPhone or Android phone.
- **No built-in `Log` or `Screenshot` domains.** Only the domains your app and its modules serve exist.
- **Android emulator latency:** requests sent back to back take about 47 ms each through `adb reverse`, against about 2 ms when an app dials `10.0.2.2` directly. Spaced-out requests are faster.
- **iOS has no time limit per connection attempt.** An attempt to a host that never answers lasts until the system gives up, and only then is retried.
- **Android connects over `ws://` only**, not `wss://`.
- **A network that dies silently goes unnoticed** by the app until TCP itself fails, on both platforms. The hub notices a silent app within about 20 seconds.
- **Copies of one AVD** share a device key and are told apart only by `#2`, `#3`, which can change between restarts.

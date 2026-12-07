# Add the debugger to your app

You add one package and one plugin. Your app then connects to a hub inside `nitro-ui start`, where tools can reach it.

You need:

- A NitroUI 0.4.0 app with `nitro-core` `1.0.0-alpha.nightly.137.gd4793c40b8b8`, and Bun 1.3.14.
- For Android, `adb` on the `PATH` of the terminal that runs the dev server.
- Your app in this repository's workspace, as `apps/<your app>` (like [`apps/example`](../apps/example)). The package isn't on npm.

## Install

1. In your app's `package.json`, add `"nitro-ui-debugger": "workspace:*"` to `dependencies`.
2. Install and link the native module:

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

## Run and check the connection

Rebuild the app, since a JavaScript reload doesn't add native code. From your app's folder, in two terminals:

```sh
bunx nitro-ui start                      # terminal 1: the dev server
bunx nitro-ui ios --device <udid>        # terminal 2, or: bunx nitro-ui android --device <serial>
```

The hub starts when the dev server builds its first bundle. The dev server's terminal then shows:

```text
[nitro-ui-debugger] hub listening on port 9230
[nitro-ui-debugger] device iPhone 17 Pro (<device key>) connected: com.example.example on ios
```

To see your app as a tool does, run this from your app's folder:

```sh
bunx nitro-ui-debugger devices
```

The same command-line tool [calls your app's methods and watches its events](CLI.md).

To show your app's own data to tools, follow [Make your library debuggable](THIRD_PARTY.md#from-javascript). The same functions work in app code. A library that plugs into the debugger lists it as a peer dependency, so you install it as above; its instructions say what else to load.

## Plugin options

All are optional.

| Option | Default | What it does |
|---|---|---|
| `port` | `9230` | The port the hub listens on. |
| `enabled` | `true` | `false` adds nothing to your bundle and starts no hub. |
| `logFile` | none | Also writes the hub's log, with debug lines, to this file. A relative path starts at your app's folder. |

## Release builds

The debugger works in Debug builds only, so you have nothing to remove before a release. In Release, the plugin does nothing, the native debugger isn't compiled and `nitro-ui-debugger`'s functions do nothing, in JavaScript, Swift and Kotlin (`sendBlob` returns -1).

Your own debug code is app code. To keep it out of Release bundles, load it only in development:

<!-- snippet: apps/example/src/index.tsx -->
```ts
if (__DEV__) require('./debug/fixture')
```

## Devices

- **iOS Simulator:** nothing to set up.
- **iOS device:** the app reaches the hub on the host it loads JavaScript from, so keep both on the same network.
- **Android emulator or device:** the plugin runs `adb reverse tcp:9230 tcp:9230` for every device `adb` lists, including ones you connect later. `nitro-ui android` forwards the dev server's own port.

You can run several at once. Tools tell them apart by name, simulator UDID or AVD name. Two running copies of one AVD look identical; the second one's key gets `#2`.

## Reconnects

The app saves the hub's address. From the second launch it connects before your JavaScript runs, so tools see it even if JavaScript fails to load.

While the hub is unreachable, the app retries every 2 seconds. A connection that stops answering is noticed within about 8 seconds on both sides, and the app reconnects. If you change the port or move to another machine, the new address is saved once your JavaScript loads.

## Troubleshooting

The hub logs to the dev server's terminal and your `logFile`. For the app's side:

```sh
xcrun simctl spawn <udid> log stream --predicate 'subsystem == "nitro-ui-debugger"'   # iOS Simulator
adb logcat -s NitroDebugger                                                          # Android
```

| What you see | What to do |
|---|---|
| No `hub listening` line | Check the plugin in `app.json`, start with `bunx nitro-ui start`, then open the app. |
| `cannot listen on port 9230, retrying every 2 s` | Stop the other process, often a second dev server, or set `port` and rebuild the app. |
| The hub listens but no device connects | Rebuild the app. Look for `cannot reach` in the app's log. |
| `the debugger did not start` in the app's console | The native module isn't in this build. Run `bunx nitro-ui prepare` and rebuild. |
| `could not connect to the hub` in the app's console | The app didn't load from a dev server. Start it and reload. |
| `adb not found: Android devices will not reach the hub` | Add `adb` to your `PATH` and restart the dev server. |
| `the debugger agent was not injected: the entry was not seen` | The plugin adds a small script to your app's entry and couldn't find the entry. Check `entry` in `app.json`. |
| `refused a device: it speaks protocol …` | The app was built with another version of the package. Rebuild and reinstall it. |

## Security

The debugger has no authentication. The hub listens on all network interfaces, like the dev server, so a program on your local network can connect to `/tool` and talk to your apps. Web pages are refused unless they come from `localhost`. Use it only on networks you trust.

## Known limits

- **Android emulator latency:** requests sent back to back take about 47 ms each through `adb reverse`.
- **Android connects over `ws://` only**, not `wss://`.
- **A very slow link can be dropped.** The app and the hub ping each other every 2 seconds and close the connection after 6 seconds without an answer. If more than 6 seconds of data is queued ahead of a ping (several MiB of JSON on weak Wi-Fi, say), a healthy link is closed and reconnects.

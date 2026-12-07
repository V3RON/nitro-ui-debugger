# Debug stack spikes

Proof for each part of `../SPEC.md`, run in isolation. Results are in SPEC Appendix A; raw events are in `spike-hub-all.jsonl`.

## Layout

- `SpikeApp/`: a NitroUI 0.4.0 app from `bunx create-nitro-ui@0.4.0 SpikeApp`, plus three local modules:
  - `Modules/SpikeDebug`: "our" package.
    - `cpp/DebugCore.cpp`: registry, router and C ABI.
    - `cpp/DebugLoaderApple.mm`: `+load`, identity and the WebSocket on iOS.
    - `cpp/DebugJni.cpp` + `android/.../DebugStartup.kt`: the same on Android.
    - `cpp/HybridDebugSession.cpp`: the per-runtime session object.
    - `src/agent.ts`: the injected JS agent.
    - `plugin/`: the Rolldown plugin and hub.
  - `Modules/SpikeThird`: a third-party module that binds optionally through `dlsym`.
  - `Modules/SpikeHard`: a third-party module linked against SpikeDebug at build time.
- `link/`: the simlock link spike (Bun and C++). See `link/README.md`.

## Rerun

```sh
cd SpikeApp
bun install                                  # runs `nitro-ui prepare`
tail -f /dev/null | bunx nitro-ui start      # dev server + plugin + hub (:9230); keep it running

# iOS: two identical simulators
xcrun simctl create Spike-A com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro com.apple.CoreSimulator.SimRuntime.iOS-27-2
xcrun simctl create Spike-B com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro com.apple.CoreSimulator.SimRuntime.iOS-27-2
bunx nitro-ui ios --device <UDID-A>
bunx nitro-ui ios --device <UDID-B>

# Android: two instances of one AVD, read-only, so the AVD is left unchanged
emulator -avd Pixel_8 -read-only -no-snapshot -no-window -port 5554 &
emulator -avd Pixel_8 -read-only -no-snapshot -no-window -port 5556 &
bunx nitro-ui android --device emulator-5554
bunx nitro-ui android --device emulator-5556

curl -s localhost:9230/state                 # connected devices and every result
```

The hub writes JSON lines to the `logFile` set in `app.json`.

Each app runs a fixed sequence on connect, then reloads itself twice (generations 1→3). The sequence covers third-party domains, local and hub calls, a broadcast, binary echo, a 256 KiB blob, and a JS domain polled every 1.5 s. Three seconds after connecting it also blocks JS for 3 s (the S-14 test).

## Gotchas found while building the spikes

- Adding `cpp/` to a module after its first build: change `Package.swift` text (any edit), then `bunx nitro-ui prepare`. SwiftPM caches the manifest.
- Android: JNI functions and code reached only through `dlsym` are dropped from `libNitroUIRuntime.so` unless the module's `android/nitro-ui.cmake` forces them in with `LINKER:--undefined=<symbol>`.
- `bunx nitro-ui bundle` needs `--asset-catalog <dir>` (iOS) when the app imports images.

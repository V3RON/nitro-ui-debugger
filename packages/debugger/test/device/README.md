# Device check

Runs the whole stack on one simulator or emulator: the app, the dev server with its hub, and a tool.
The app changes of step 1 are the same on both platforms.

## iOS

1. For the run only, in `apps/example` (don't commit these two changes):
   - add to `app.json`:
     `"bundler": { "plugins": [["nitro-ui-debugger/plugin", { "logFile": ".nitro/debugger-hub.log" }]] }`
   - add to `src/index.tsx`: `import '../../../packages/debugger/test/device/fixture'`
2. Create a simulator of your own, build and install: `bunx nitro-ui ios --device <udid>`.
3. Start the dev server in a terminal: `bunx nitro-ui start` (`r` reloads the app).
4. Launch: `xcrun simctl launch <udid> <bundle id> -NitroUIDevServerURL http://localhost:8081`.
5. From this directory:
   - `bun device-check.ts watch` prints what the hub pushes to tools (`Target.*`, `Device.domain*`);
   - `bun device-check.ts state` prints `Device.state`: the `connectionId` stays across reloads;
   - `MANY=100 bun device-check.ts check 262144 1048576 6291456` round-trips the `DeviceCheck` JS
     domain, checks `enable` / `disable`, receives `sendBlob` blobs of those sizes, then 100 small
     ones on the same socket. Leave the sizes and `MANY` out to skip blobs.

Native log lines: `xcrun simctl spawn <udid> log stream --predicate 'subsystem == "nitro-ui-debugger"'`.

## Android

1. The two app changes of iOS step 1.
2. Start an existing AVD without saving anything to it: `emulator -avd <name> -read-only`.
3. Build: `bunx nitro-ui android --build-only --abi arm64-v8a`, then `adb install -r <the APK it prints>`.
4. Start the dev server: `bunx nitro-ui start` (`r` reloads the app). Its first bundle request starts the
   hub, which runs `adb reverse tcp:9230`.
5. `adb reverse tcp:8081 tcp:8081`, then
   `adb shell am start -n com.example.example/.MainActivity --es NitroUIDevServerURL http://localhost:8081`.
6. `device-check.ts` as in iOS step 5. A cold start: `adb shell am force-stop com.example.example`, then
   start it again.

Native log lines: `adb logcat -s NitroDebugger`.

### The socket alone

`bun socket-check.ts` is a fake hub on port 9231 that sends fragments, bad frames and close codes, never
answers one upgrade and drops one connection. With the Debug app installed and no dev server running (so
no JS replaces the URL), point the saved URL at it and start the app:

```sh
adb reverse tcp:9231 tcp:9231
adb shell am force-stop com.example.example
echo '<map><string name="hubUrl">ws://localhost:9231/device</string></map>' |
  adb shell "run-as com.example.example sh -c 'mkdir -p shared_prefs && cat > shared_prefs/nitro-ui-debugger.xml'"
adb shell am start -n com.example.example/.MainActivity
```

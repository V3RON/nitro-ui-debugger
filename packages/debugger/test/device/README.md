# Device check

Checks the app, the dev server's hub and a tool by hand, on one simulator or emulator. To check everything automatically, run `bun scripts/e2e.ts` from the repository root. It runs on two simulators and one emulator and also freezes the network under them (`--simulators 1 --soak 120` for one simulator and two idle minutes first).

Run `bun install` at the repository root first. `nitro-ui` commands run in `apps/example`; `bun …-check.ts` commands run in this folder.

## iOS

1. Create a simulator of your own, then build and install: `bunx nitro-ui ios --device <udid>`.
2. Start the dev server: `bunx nitro-ui start` (`r` reloads the app).
3. Launch: `xcrun simctl launch <udid> <bundle id> -NitroUIDevServerURL http://localhost:8081`.
4. [Run the checks](#run-the-checks).

Native log: `xcrun simctl spawn <udid> log stream --predicate 'subsystem == "nitro-ui-debugger"'`.

## Android

1. Start an AVD without saving to it: `emulator -avd <name> -read-only`.
2. Build with `bunx nitro-ui android --build-only --abi arm64-v8a`, then `adb install -r <the APK it prints>`.
3. Start the dev server: `bunx nitro-ui start` (`r` reloads the app).
4. Launch:

   ```sh
   adb reverse tcp:8081 tcp:8081
   adb shell am start -n com.example.example/.MainActivity --es NitroUIDevServerURL http://localhost:8081
   ```

5. [Run the checks](#run-the-checks). For a cold start, run `adb shell am force-stop com.example.example` and launch again.

Native log: `adb logcat -s NitroDebugger`.

## Run the checks

- `bun device-check.ts watch` prints the `Target.*` and `Device.domain*` events the hub sends.
- `bun device-check.ts state` prints `Device.state`. The `connectionId` stays the same across reloads.
- `MANY=100 bun device-check.ts check 262144 1048576 6291456` calls the `DeviceCheck` JS domain, checks `enable` and `disable`, receives blobs of those sizes, then 100 small ones. Leave out the sizes and `MANY` to skip blobs.

With several devices connected, set `DEVICE=<deviceKey>`.

## Check the Android socket alone

`bun socket-check.ts` is a fake hub on port 9231 that sends fragments, bad frames and close codes, never answers one upgrade, drops one connection and leaves pings unanswered. Install the Debug app, stop the dev server (so JavaScript doesn't replace the URL), then point the saved URL at the fake hub and start the app:

```sh
adb reverse tcp:9231 tcp:9231
adb shell am force-stop com.example.example
echo '<map><string name="hubUrl">ws://localhost:9231/device</string></map>' |
  adb shell "run-as com.example.example sh -c 'mkdir -p shared_prefs && cat > shared_prefs/nitro-ui-debugger.xml'"
adb shell am start -n com.example.example/.MainActivity
```

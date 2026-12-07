# Device check (iOS)

Runs the whole stack on one simulator: the app, the dev server with its hub, and a tool.

1. For the run only, in `apps/example` (don't commit these two changes):
   - add to `app.json`:
     `"bundler": { "plugins": [["nitro-ui-debugger/plugin", { "logFile": ".nitro/debugger-hub.log" }]] }`
   - add to `src/index.tsx`: `import '../../../packages/debugger/test/device/fixture'`
2. Create a simulator of your own, build and install: `bunx nitro-ui ios --device <udid>`.
3. Start the dev server in a terminal: `bunx nitro-ui start` (`r` reloads the app).
4. Launch: `xcrun simctl launch <udid> <bundle id> -NitroUIDevServerURL http://localhost:8081`.
5. From this directory:
   - `bun device-check.ts watch` prints what the hub pushes to tools (`Target.*`, `Device.domain*`);
   - `MANY=100 bun device-check.ts check 262144 1048576 6291456` round-trips the `DeviceCheck` JS
     domain, checks `enable` / `disable`, receives `sendBlob` blobs of those sizes, then 100 small
     ones on the same socket. Leave the sizes and `MANY` out to skip blobs.

Native log lines: `xcrun simctl spawn <udid> log stream --predicate 'subsystem == "nitro-ui-debugger"'`.

# NitroUI Debug Stack: Specification

Status: v1, 2026-12-07. Implemented on `main`; the build's own changes are in Appendix C.1. Written against **NitroUI 0.4.0** (`nitro-ui-cli`, `nitro-ui-bundler`, `nitro-ui-runtime` 0.4.0) and **Nitro v1** (`nitro-core 1.0.0-alpha.nightly.137.gd4793c40b8b8`).

Every factual claim carries one of these marks:

| Mark | Meaning |
|---|---|
| **[S-n]** | Shown at runtime by spike *n* (Appendix A). |
| **[src]** | Read in source; the file and line follow. |
| **[impl]** | Built and proven by a test or the end-to-end run named next to it. |
| **[design]** | A decision this spec makes. Not yet exercised. |
| **[untested]** | Believed true, not verified. Listed again in §13. |

In `[impl: …]`, `e2e N` is assertion *N* of `scripts/e2e.ts`; `*.test.ts` names a host test file and a quoted title in it; a `snake_case` name is a C++ test under `packages/debugger/test/cpp/`.

---

## 1. Goal

One debugging connection per running app, shared by every debugging tool. The hub (on the developer's machine) must know **which device** each connection belongs to, including several simulators or emulators on one machine. Tools talk to devices with one protocol that carries JSON messages and binary streams.

### Non-goals

- **The Hermes debugger / Chrome DevTools Protocol.** NitroUI builds Hermes with the debugger off ([src] `nitro-ui-runtime/android/CMakeLists.txt:13`, `set(HERMES_ENABLE_DEBUGGER OFF …)`), and it stays off for performance. The protocol below borrows CDP's shape (`Domain.method`, ids, events), not CDP itself.
- **Changes to NitroUI core.** The stack ships as a separate package (§10 covers moving it into core later).
- **Release builds.** Nothing here runs in Release (§9).

## 2. In plain words

Think of the app as a **house**. Each JavaScript runtime is a **guest**: on every reload one guest leaves and a new one arrives.

- The **phone line belongs to the house**, not the guest. Native code opens the WebSocket at app start and keeps it through every reload. [S-3]
- The house has a **name tag**: "I'm the simulator with UDID 05CD…". The hub can't tell from the network, because every simulator and emulator connects from the same address. [S-8]
- **Letters and parcels.** Small messages are JSON letters; big data travels on numbered conveyor belts (binary channels), so a big parcel never holds up the letters, provided each side counts what the other has actually received (§5.4). [S-15]
- **The front desk is native.** Native code receives everything and answers most questions itself, even while JavaScript is stuck. Messages meant for JavaScript are passed to the current guest. [S-14]
- **Other modules can plug in.** Any native module can find the front desk at runtime and offer its own services, or call and listen to others. If the debugger isn't installed, the module simply gets no answer and carries on. [S-9; impl: `scripts/e2e-without-debugger.ts`]

```mermaid
flowchart LR
  subgraph Mac["Developer machine"]
    subgraph DS["nitro-ui start (dev server process)"]
      P["Our Rolldown plugin"] --> HUB["Hub :9230<br/>registry · router"]
    end
    TOOLS["Tools: inspectors, CLI, MCP / AI agents"]
  end
  subgraph Dev1["iOS Simulator A"]
    N1["Native front desk<br/>(our Nitro module)"]
  end
  subgraph Dev2["Android emulator"]
    N2["Native front desk"]
  end
  N1 <== "WebSocket ws://localhost:9230/device" ==> HUB
  N2 <== "adb reverse tcp:9230" ==> HUB
  TOOLS <== "WebSocket /tool" ==> HUB
```

## 3. Package layout

One package for the app, `nitro-ui-debugger` (`packages/debugger`) [impl: the builds of `scripts/e2e.ts`]. v1 is used from this repository; nothing is published to npm yet (D-14). Its Apple module name and Android library name **must not start with `NitroUI` or `NitroModules`**; the CLI rejects those ([src] `nitro-ui-cli/src/nativeModules.ts:100,106`). Both are `NitroDebugger`.

| Part | Path in package | Runs in | Proven by |
|---|---|---|---|
| Nitro module (native C++ core, Swift/ObjC++ and Kotlin glue, JS facade) | `cpp/`, `ios/`, `android/`, `src/` | the app | S-1…S-11, S-14 |
| JS agent, injected into `app.js` | `src/agent.ts` | the app's JS runtime | S-6, S-12 |
| Rolldown plugin + hub | `plugin/` (export `./plugin`) | the dev server (Bun) | S-12, S-13 |
| Link (binary channels), shared TypeScript | `packages/link` (`nitro-ui-debugger-link`), a private workspace package (D-1, D-14) | hub and tools | S-15 |
| C ABI header for third parties | `cpp/NitroDebugger/nitro_debug.h` | third-party modules | S-9 |
| Protocol types | `packages/protocol` (`nitro-ui-debugger-protocol`), a private workspace package (D-1, D-14) | hub, agent, tools | [impl: `types.test.ts`, `validate.test.ts`] |

The app adds the package as a **direct dependency**. The CLI only links native modules that are direct `dependencies`/`optionalDependencies` or match an `app.json` `modules` pattern ([src] `nitro-ui-cli/src/nativeModules.ts:46-49,67-68`). It registers the plugin in `app.json` ([src] `nitro-ui-cli/src/appConfig.ts:10-11`):

```json
{ "bundler": { "plugins": [["nitro-ui-debugger/plugin", { "port": 9230 }]] } }
```

The agent imports `nitro-ui-dev` (`DevBundles`) and the facade imports `nitro-core`. Declare `nitro-ui-dev`, `nitro-ui-renderer` and `nitro-core` as **peerDependencies** matching the app's NitroUI version, so the app's copies are used [design; declared in `packages/debugger/package.json:23-27`, no test]. With Bun's isolated installs, a package the app doesn't depend on isn't importable from the app's own code, which the spike ran into [S-12].

## 4. Device identity

The hub never trusts the network address: two simulators and two `adb reverse`d emulators all arrive from `[::1]`/`127.0.0.1` [S-8]. The device reports its own identity.

**Decision: match React Native.** The device's key is a hash of a stable per-device id plus the app id, as in React Native (§11). This has a known limit: two instances of the same AVD running at once (`-read-only`), or copies of one AVD booted from the same snapshot, report the same `ANDROID_ID` and AVD name, so they get the same key [S-8]. React Native has the same limit, so we accept it.

### 4.1 Host-side tag (optional, not in v1)

If the limit above ever matters, the hub can tag Android devices from the host:
- **Per-serial ports:** the plugin gives every adb serial its own host port and runs `adb -s <serial> reverse tcp:9230 tcp:<hostPort>`. The app always dials `localhost:9230`; the port the socket arrives on names the serial. This told apart two instances of the same AVD [S-8].
- **PID matching:** compare the `pid` from `hello` with `adb -s <serial> shell pidof <package>`. Also worked in [S-8].

Neither is required for v1.

### 4.2 Self-reported identity (`Device.hello`)

| Platform | Stable device field | Notes |
|---|---|---|
| iOS Simulator | `SIMULATOR_UDID` env var; equals the `simctl` UDID [S-8] | Also `SIMULATOR_DEVICE_NAME`, `SIMULATOR_MODEL_IDENTIFIER`, `SIMULATOR_RUNTIME_VERSION` [S-8] |
| iOS device | `identifierForVendor` | Differs per simulator too [S-8]; physical device [untested] |
| Android emulator | `ro.boot.qemu.avd_name` (readable from the app by reflection on `SystemProperties.get` **and** by `getprop`) [S-8] | `ro.kernel.qemu.avd_name` is empty on API 36; `ro.serialno` is not readable from the app [S-8] |
| Android (any) | `Settings.Secure.ANDROID_ID` | Per app signing key. It differed from the shell's value on the same emulator [S-8]. **Two instances of the same AVD report the same `ANDROID_ID` and AVD name** [S-8]. |

### 4.3 Keys the hub assigns

- `deviceKey`: computed **by the hub** from `hello` as the first 20 bytes, in hex, of `sha256(platform + ":" + stableId + ":" + appId)`, the same length as React Native. `stableId` is `identifierForVendor` on iOS (it differed between two identical simulators [S-8]) and `ANDROID_ID` on Android, as in React Native [impl: `device-key.test.ts`; `connections.test.ts` "computes the device key from hello"; e2e 1]. Computing it on the hub keeps devices simple and lets the scheme change without an app rebuild.
- `hello` also carries `SIMULATOR_UDID` and the AVD name as plain metadata, not part of the key, so tools can show the device's name and match a device to its `simctl` UDID [S-8].
- `processId`: random per app process, so the hub can tell a cold start from a reload [impl: e2e 6, e2e 7].
- `connectionId`: random per socket. In the spikes one `connectionId` survived several reloads [S-3].

**Duplicate keys.**
- **Same `deviceKey`, different `processId`, old socket closed or idle:** the new socket replaces the old one. That's a restarted app.
- **Both sockets alive:** that's the collision above. The hub keeps both, gives the second one a suffixed key (`<deviceKey>#2`) and logs a warning [impl, with fake devices: `connections.test.ts` "keeps two live devices with one key as the key and #2, over reconnect cycles"].

Closing the older socket instead would make the two devices replace each other forever, because each reconnects every 2 s (§6.2). React Native's proxy replaces a device with the same id in place ([src] `@react-native/dev-middleware/dist/inspector-proxy/Device.js:152`, `dangerouslyRecreateDevice`).

## 5. Wire protocol

### 5.1 Transport

- One WebSocket per app process: `ws://<host>:<port>/device`. Tools use `ws://<host>:<port>/tool` [impl: e2e 1, e2e 5].
- **Text frame:** exactly one JSON message (§5.2).
- **Binary frame:** one link envelope (§5.4).
- Both directions carry both frame types. Text and binary both crossed natively on iOS (`URLSessionWebSocketTask`) and Android (a minimal RFC 6455 client in Kotlin) [S-7].
- **Heartbeat:** the hub sends a WebSocket ping every 5 s and closes a socket that misses 3 pongs in a row [impl: `connections.test.ts` "closes a device after 3 missed pongs, and only that one"]. The same pings carry the acknowledgement that measures unsent bytes (§5.4). Without a heartbeat the hub can't tell a crashed app from a quiet one, and the duplicate-key rule in §4.3 depends on it.
- **Size limits:** one JSON message is at most 1 MiB; anything bigger goes through a channel. Receivers close the socket with code 1009 above 16 MiB [impl: `connections.test.ts` "closes with 1009 above 16 MiB"; `messages_are_at_most_one_mebibyte`, `frames_over_16_mebibytes_close_the_socket`].

### 5.2 JSON messages

```ts
type Address = { device?: string; target?: string }          // tool <-> hub only; the hub strips it before forwarding
type Request  = Address & { id: number; method: `${Domain}.${string}`; params?: unknown; channels?: string[] }
type Response = Address & { id: number; result?: unknown; error?: { code: ErrorCode; message: string }; channels?: string[] }
type Event    = Address & { method: `${Domain}.${string}`; params?: unknown; channels?: string[] }
type ErrorCode = 'TargetUnavailable' | 'MethodNotFound' | 'InvalidParams' | 'Timeout' | 'Internal'
```

- A message with `id` and `method` is a request; `id` alone is a response; `method` alone is an event.
- **Routing on the device is by domain name.** Domain names are unique per device across native and JS, so `target` isn't needed to route; it's reserved for later (e.g. JS workers) [impl: `requests_are_routed_by_domain_and_params_stay_exact`].
- Ids are scoped to the sender, so both sides count from 1 without clashing [impl: `routing.test.ts` "two tools sending the same id each get their own response"]. The spike used a separate range for device ids, which turned out unnecessary.
- **Both directions can make requests.** The hub asks the device; a device module asks the hub (`Hub.time` in [S-11]).
- A request for a domain nobody registered fails with `TargetUnavailable` [S-11].
- `channels` lists link channel ids this message refers to; payloads refer to them by index (`{ "body": { "channel": 0 } }`). The hub rewrites only this field when it relays [S-15].
- `params` stays raw JSON until the handler decodes it, in the handler's language [impl: `requests_are_routed_by_domain_and_params_stay_exact`; `payloads.test.ts`].

### 5.3 Built-in domains

| Domain | Owner | Methods / events |
|---|---|---|
| `Device` | native core | `hello` (event, first message after connect) [S-3]; `state` [S-3] |
| `Target` | native core | `created` / `destroyed` events `{ target: "js", generation }` [S-5]; no domain list |
| `Hub` | hub | `time` [S-11]; `hello` (tools, request or event), `listDevices`, `deviceAdded`/`Removed`, `registerDomain` (tools) [impl: `routing.test.ts` "domain announcements", "device labels", "requests from a device"; e2e 1] |
| `Log`, `Screenshot` | — | Reserved names, with payload types in `packages/protocol`; not implemented in v1 (T9 deferred by the user). `Network` and `ViewTree` are reserved names with nothing defined. |

Third-party domains: `[A-Z][A-Za-z0-9]*` with a vendor prefix (`MMKVStorage`). The names above are reserved. Registering a name twice fails: `register_domain` returns -1 [impl: `abi_register_and_unregister`, `domain_names_are_checked_and_unique`; the spike returned 0 for first registrations, S-9].

Each domain declares a version [impl: `hello_is_the_first_message_and_lists_native_domains`]. C and JS domains are version 1 (C.1).

**`Device.hello`** is the device's first message on every socket [impl: `hello_is_the_first_message_and_lists_native_domains`; e2e 1; the spike sent a subset, S-3]:

```ts
{ method: 'Device.hello', params: {
    protocol: 1, link: 1,                       // a mismatch: the hub closes with 4001 and logs both versions
    connectionId: string, processId: string,
    identity: {
      platform: 'ios' | 'android', appId: string, stableId: string,   // stableId feeds deviceKey (§4.3)
      name: string, model: string, osVersion: string,
      simulatorUdid?: string, avdName?: string, pid: number },        // labels only
    domains: { name: string; version: number }[] } }                   // native domains registered so far (JS ones follow as Device.domainAdded)
```

**Domain announcements** [impl: e2e 2; `native_domains_registered_after_hello_are_announced`, `a_runtime_that_ends_removes_its_domains_before_it_is_destroyed`; decided 2026-12-07, D-8]:
- Every domain registered after `hello`, native or JS, is announced with `Device.domainAdded { name, version, target?, generation? }`. JS domains carry `target: "js"` and the runtime's `generation`; native ones leave both out. The hub uses the owner for the JS timeout (§7.5) and for `Hub.listDevices` targets.
- When a newer runtime registers a name the device already lists, the `domainAdded` moves the domain to the new owner.
- `Device.domainRemoved { name }` is sent when a native domain is unregistered (`unregister_domain`, §8.1) and for each JS domain dropped when its runtime ends, before `Target.destroyed`.
- `Target.created` / `Target.destroyed` mark runtimes only; they carry no domain list.
- **Enables are kept by name.** The device accepts `<Domain>.enable` / `disable` for any valid domain name, registered or not, and an owner that registers later is told the current state. Enables are cleared when the socket drops; after every `hello` the hub sends `enable` again for each domain of that device that still has subscribers.

**Enabling events.** A tool sends `<Domain>.enable` / `<Domain>.disable` for one device. The hub counts subscribers per device and domain. It forwards `enable` to the device only for the first subscriber and `disable` only after the last one leaves. A tool that disconnects counts as disabling everything it enabled. The device core keeps the set of enabled domains, tells the domain owner when it changes (§8.1), and still sends events for domains nobody enabled only if the owner asks to. The hub drops events with no subscribers [impl: `routing.test.ts` "enable aggregation"; `enable_and_disable_are_tracked_and_the_owner_is_told_of_changes`; e2e 3, e2e 4].

### 5.4 Binary channels (from simlock's link)

Borrowed from simlock's `src/link` at commit `e2a48daa` ([src] `src/link/envelope.ts`, `channel.ts`, `scheduler.ts`). Everything below is **[src]** unless marked.

```
binary frame:  [ type: u8 ][ channel: u32 big-endian ][ payload … ]
type:          1 OPEN (payload = channel id, [A-Za-z0-9-]{1,32})  2 DATA (≤ 64 KiB)
               3 END   4 STOP   5 CREDIT (u32)   6 RESET (reason u8: 1 aborted, 2 stalled, 3 not-accepted, 4 invalid)
```

- The side that dials (device, tool) numbers its channels odd; the hub numbers its channels even. Numbers are never reused on a connection.
- `OPEN` always goes out before the JSON message that names the channel.
- Flow control is per channel: 4 MiB in flight before a `CREDIT`. At most 64 open channels per side.
- Priority lane: JSON first, but bulk data gets one turn per 64 KiB of priority traffic. The scheduler stops pulling bulk data while the transport holds 256 KiB unsent.
- A broken channel resets alone; the connection stays up.
- The constants are fixed; both ends must agree. `hello` carries the link version, and a mismatch is refused [impl: `connections.test.ts` "closes with 4001 on a version mismatch and logs both versions"].
- The link needs only `envelope.ts`, `channel.ts`, `scheduler.ts` and `index.ts` at runtime; its port imports are type-only. It bundled for `--target=browser`, and 74 of simlock's 75 link tests passed under `bun test` [S-15]. The failure comes from Bun: its `Buffer.byteLength` counts a lone surrogate as 2 bytes, while Node and `TextEncoder` count 3.

**Every transport must measure "unsent" by acknowledgement.** The scheduler stops pulling bulk data when `transport.unsentBytes` reaches 256 KiB. If that number only counts the local buffer, the operating system's socket buffer hides most of the queue, and JSON waits behind bulk data:

| Over a link capped at 20 MB/s, while 50 MB streams [S-15] | JSON round trip p50 / p99 |
|---|---|
| Unsent from Bun's `getBufferedAmount()` (server) | 222 / 254 ms |
| No signal (Bun's client `WebSocket.bufferedAmount` is always 0 in Bun 1.3.14) | 232 / 259 ms |
| Unsent = bytes sent − bytes the peer acknowledged (ping carrying a byte count, answered by pong) | 8.0 / 17 ms |

So every adapter (hub, tools, and the device's C++ side) computes `unsentBytes` as bytes sent minus bytes acknowledged, with one acknowledgement in flight at a time [S-15]. On iOS, `URLSessionWebSocketTask.sendPing(pongReceiveHandler:)` takes no payload; a pong still proves the peer read everything sent before the ping, so record the byte count when the ping goes out [impl: `a_ping_without_a_payload_records_the_count_when_it_goes_out`; e2e 3, 1 MiB and 6 MiB blobs on two iOS simulators]. Inferred cost: at most 256 KiB of bulk data per round trip, which limits throughput on high-latency links.

Spike results for the link itself are in [S-15]: extraction, a Bun transport, priority under load, relay through a hub, and C++ byte parity.

### 5.5 Relaying channels through the hub

Channel numbers belong to one connection, so the hub relays a channel by accepting it on one link, opening a new one on the other, rewriting `channels[]` in the JSON message that names it, and piping `readable → writable` [S-15].

Measured over three processes (device → hub → tool, 20 MB, tool reading at 1 MB/s) [S-15]:
- The data arrived intact.
- The tool accepted the channel synchronously inside the handler for the forwarded message, which shows `OPEN` arrived first.
- The hub held at most 4,259,840 bytes (4 MiB + 64 KiB).
- At most 8,454,144 bytes were in flight from device to tool, about two credit windows.

Rules the link imposes on a hub with several devices and tools (read in the link's code, [src] simlock `src/link` at `e2a48daa`):
- **Its own routing map.** Ids and numbers are unique per link only (`index.ts:50-51,177-180`), so the hub keeps its own (link, channel) ↔ (link, channel) map.
- **64 open channels per side per link** (`index.ts:34`). All devices relaying to one tool share the hub's 64 slots on that tool's link. A 65th `openChannel` waits; a 65th `OPEN` from a peer is dropped. On the hub the wait is at most 20 s, then the message fails with `TargetUnavailable` (C.1); a device fails its 65th at once (D-12).
- **Fixed timers.** A device channel must be accepted within 30 s (`channel.ts:119-122`), and a writer waiting for credit fails as stalled after 60 s (`channel.ts:337-350`). So devices open channels only in reply to a tool's request [impl: `channels_belong_to_a_request_from_the_current_socket`, `send_blob_outside_a_handler_throws`]. A tool that stops reading for a minute (say, paused at a breakpoint) loses its channel.
- **Text has no flow control** (`scheduler.ts:40,88-91`). The hub bounds JSON queued for a slow tool and drops or refuses past the bound (8 MiB, C.1) [impl: `connections.test.ts` "drops past the queue bound with a log line, and tells a waiting request"].
- **One dispatcher per link.** Text that arrives before the first `onData` listener goes to that listener only (`index.ts:92-93,210-216`), so each link gets exactly one dispatcher, attached immediately.
- **Closing a link fails all its channels** (`index.ts:122-125`). The hub aborts the matching leg on the other link itself.

```mermaid
sequenceDiagram
  participant T as Tool
  participant H as Hub
  participant D as Device (native)
  T->>H: {id:7, device:"3f9a5c…", method:"Heap.snapshot"}
  H->>D: {id:7, method:"Heap.snapshot"}
  D->>H: bin OPEN #3 "a9f"
  D->>H: {id:7, result:{snapshot:{channel:0}}, channels:["a9f"]}
  Note over H: accept "a9f", open #2 "c41" toward the tool,<br/>rewrite channels[], pipe the streams
  H->>T: bin OPEN #2 "c41"
  H->>T: {id:7, result:{snapshot:{channel:0}}, channels:["c41"]}
  loop credit-paced
    D->>H: DATA #3
    H->>T: DATA #2
    T-->>H: CREDIT #2
    H-->>D: CREDIT #3
  end
```

## 6. The device side

### 6.1 Startup

```mermaid
sequenceDiagram
  participant OS as iOS / Android
  participant Core as Our native core
  participant TP as Third-party modules
  participant JS as JS runtime
  participant Hub
  OS->>Core: +load (iOS) / activityInitializer (Android)
  OS->>TP: +load / activityInitializer (any order)
  TP->>Core: dlsym("nitro_debug_api_v1") → register_domain(...)
  OS->>Core: didFinishLaunching (iOS)
  opt hub URL saved by a previous run
    Core->>Hub: connect before JS
  end
  JS->>Core: new DebugSession()  (agent, injected by the plugin)
  JS->>Core: DebugSession.connect(ws://<dev server host>:<port>/device)
  Core->>Hub: Device.hello, Target.created {generation:1}
```

**iOS.** A `+load` method in an Objective-C++ file of our module runs at image load. Nitrogen's own autolinking uses the same hook ([src] `nitrogen/generated/apple/<Module>Autolinking.mm:20`, `+ (void)load`; generator [`createHybridObjectInitializer.ts`](https://github.com/margelo/nitro/blob/v1/packages/nitrogen/src/autolinking/apple/createHybridObjectInitializer.ts)).
- `+load` ran on the main thread about 100 ms before `didFinishLaunching` [S-1].
- **The file needs no references to stay linked.** The `+load` files in all three spike modules were referenced by nothing, and all three ran [S-1].
- `+load` only registers state and subscribes to `UIApplication.didFinishLaunchingNotification`. Identity (which needs `UIDevice`) and networking start in that notification [S-1].
- Registration state is a function-local static, because the order of `+load` calls across modules is unspecified [S-1: the debugger's `+load` happened to run first].

**Android.** Our `package.json` declares `nitroUI.android.activityInitializer` ([src] `nitro-ui-cli/src/prepareAndroid.ts:12,46-57`).
- The initializer ran before the first JS runtime on the main thread [S-2].
- It runs for **each Activity**, so the setup is guarded to run once per process [design; the guard is in `NitroDebuggerStartup.kt:28`; Activity recreation is untested].
- It calls `System.loadLibrary("NitroUIRuntime")` before its first JNI call [S-2].

**Connecting before JS.** On a cold start the core reads the hub URL it saved last time (`NSUserDefaults` / `SharedPreferences`) and connects immediately. The socket was open **before** the first JS runtime existed: about 80 ms earlier on iOS and about 350 ms on Android [S-4]. On the very first launch there is no saved URL; the JS agent provides it (§6.3).

### 6.2 The socket survives reloads

- The core owns the socket for the life of the process. JS reloads replace the runtime, not the socket.
- One socket (`connectionId`) carried three JS runtimes (generations 1→3) on both platforms; the hub saw no reconnect [S-3].
- Reconnects: on close, the core retries every 2 s. After the dev server restarted, both simulators were reconnected about 200 ms after the hub came back [S-13].

### 6.3 The JS agent and the session object

The plugin injects the agent at the top of the app's entry (§7). Per runtime, the agent:

1. creates one `DebugSession` HybridObject and keeps it on `globalThis`;
2. reads the dev server URL from `nitro-ui-dev`'s exported `DevBundles.getServerURL()` and calls `DebugSession.connect("ws://<host>:<port>/device")`. The core ignores the call if it is already connected to that URL [S-3];
3. registers its JS domains.

**End of a runtime.** `DebugSession` is a C++ HybridObject; Nitro HybridObjects are `jsi::NativeState` ([src] `NitroModules/HybridObject.hpp:29`). When the runtime is torn down, the session's destructor runs. The core then drops that runtime's JS domains and sends `Target.destroyed` [S-5].
- The destructor ran **before** the next runtime was created: 31–34 ms earlier on iOS, 86–108 ms on Android [S-5].
- It ran on a **non-JS thread** on both platforms [S-5]. The destructor must be thread-safe and must never call into JS.

### 6.4 What JavaScript can do (the subset)

| Capability | Native | JS |
|---|---|---|
| Socket, identity, `hello`, reconnects | ✅ | ❌ |
| Serve a domain (JSON in, JSON out) | ✅ | ✅ `registerDomain(name, handler)`; dropped on reload [S-6] |
| Emit events | ✅ | ✅ `emit(domain, event, json)` [impl: e2e 3; `events_are_emitted_for_the_runtime_and_dropped_while_disconnected`] |
| Send binary | ✅ channels | ✅ `sendBlob(ArrayBuffer): number`, only inside a JS domain handler: native copies the bytes, opens a channel for that reply and returns its index for the reply JSON (`{ "channel": <index> }`); the core lists it in the response's `channels[]`. Outside a handler it throws [S-6; reply-only form decided 2026-12-07, D-9] |
| Read binary, accept channels, credits | ✅ | ❌ |

- JS handlers are Nitro `Callback`s. The core calls them from the socket thread with `callAsync`, which hops to the JS thread through Nitro's `Dispatcher` and returns a `Promise` ([src] `NitroModules/Callback.hpp:104,172-195`). Of 310 round trips, all but three took ≤ 13 ms. One took 98 ms; the other two waited out the 3 s JS block in [S-14] [S-6].
- In v1 a JS handler returns its JSON string synchronously, which is what the spike ran [S-6]. Handlers that return a `Promise<string>` are [untested]: Nitro would see a JS callback returning a promise, a nested `Promise<Promise<string>>`.
- If the runtime is gone, `callAsync` returns a rejected promise instead of throwing ([src] `Callback.hpp:173-177`) [untested at runtime].
- **Blobs belong to a reply** (D-9): a device opens channels only in reply to a tool's request (§5.5), so `sendBlob` is valid only while a JS handler runs, and its channel goes out with that handler's response.
- **Blobs are copied when JS hands them over**, so a transfer can finish after its runtime is gone. A 256 KiB blob arrived with a matching checksum in each of the 3 generations, on both platforms [S-6].

### 6.5 Threads

| Work | Thread | Evidence |
|---|---|---|
| Socket I/O and routing | the socket's own thread or queue | [S-1, S-2] |
| Native domain handlers | called on the routing thread; must not block; hop to main for UI work | [impl: `abi_callbacks_run_on_the_routing_thread`] |
| JS domain handlers | JS thread (the main thread in NitroUI), via `callAsync` | [S-6] |
| Session destructor | any thread | [S-5] |

**Native domains keep working while JS is stuck.** With JS busy for 3 s, native requests answered in 2 ms, and the queued JS requests were answered as soon as JS was free [S-14]. The hub enforces a timeout on requests to JS domains and answers `Timeout` [impl: `routing.test.ts` "a JS domain times out after 5 s, a native one after 10 s, and late replies are dropped"].

## 7. The Rolldown plugin and the hub

### 7.1 When the plugin runs

NitroUI calls each plugin factory once per build, with `{ root, platform, mode }` ([src] `nitro-ui-bundler/src/plugins.ts:12-17,43`). In practice:

| Process | `argv` | `mode` | Seen in |
|---|---|---|---|
| Dev server (`nitro-ui start`), once per platform, when that platform's first device asks for a bundle | `…/nitro-ui-bundler/src/dev.ts …` | development | [S-12] |
| Xcode Debug build ("Bundle JavaScript" phase) | `…/nitro-ui-cli/src/cli.ts bundle --root … --xcode` | **development** | [S-12] |
| Gradle Debug build | `…/cli.ts bundle --root …` | **development** | [S-12] |
| `nitro-ui bundle` / `--release` | `…/bin.js bundle …` | development / production | [S-12] |

Rules that follow:

- **Debug native builds run the plugin in development mode** in short-lived processes. Only the dev server may own the hub. Rolldown's `this.meta.watchMode` was `false` in **every** process, including the dev server, so it can't tell them apart [S-12]. Until core exposes a flag (§10), the plugin starts the hub only when the process is the dev server: `argv[1]` ends with `nitro-ui-bundler/src/dev.ts` [S-12]. The spike used the opposite test ("`argv` has no `bundle`"). A positive check is safer, because a new short-lived command wouldn't start a hub by accident [impl: `plugin.test.ts` "recognises the dev server by argv[1], with either separator"]. If the port is taken, the plugin retries every 2 s and logs it [impl: `connections.test.ts` "retries a taken port every 2 s and logs it"].
- The plugin module is imported once per process. Its module-level singleton was shared by the iOS and Android factory calls in one dev server (`hubAlreadyRunning: true` on the second call) [S-12].
- The hub server is `unref()`'d. One-shot bundles exited in about 1 s [S-12].
- **Production mode returns a no-op plugin.** The release bundle contained no trace of the agent; the development bundle did [S-12].

### 7.2 Injecting the agent

- The `options` hook reads the entry from `input`; `transform` prepends `import "<agent path>"` to that exact module only [S-12].
- **Matching by file name is wrong:** a `/src/index.tsx?$/` match also hit `nitro-ui-renderer`, `nitro-ui-core` and four other packages' entries [S-12].
- The agent's config (port, …) is inlined by `transform` replacing a string placeholder, parsed with `JSON.parse` [S-12].

### 7.3 Reaching the hub

- **iOS Simulator:** `localhost:<port>` reaches the Mac directly [S-3].
- **Android:** the plugin runs `adb reverse` itself. It follows `adb track-devices` and reverses the hub port for each device [impl: `system.test.ts` "reverses the hub port for each device that appears"; e2e 1 on Android]. The spike polled every 10 s instead [S-8, S-13]. NitroUI's CLI reverses only the dev server port ([src] `nitro-ui-cli/src/buildAndroid.ts:114`).
- **Physical iOS devices** need the hub advertised over Bonjour, as the dev server already does with `dns-sd` ([src] `nitro-ui-bundler/src/dev.ts:263`). The plugin advertises it [impl: `system.test.ts` "registers the hub with dns-sd on macOS and stops with it"], but nothing on the device browses it yet: devices take the host from the dev server URL. No physical device has run [untested].
- **When the hub starts:** lazily, when the dev server starts its first platform engine (§7.1). After a dev server restart, the apps' HMR clients reconnected within about 4 s, which started an engine and the hub [S-13].

### 7.4 What the hub does

- **Registry:** `deviceKey` → socket, identity, `connectionId`, `processId`, JS targets.
- **Router:** tool requests by `device` and `target`; device requests to `Hub.*` or to a tool that registered the domain.
- **Channel relay** (§5.5).
- **Never parses domain payloads.**

The spike hub covered the device side of this [S-3, S-11] and showed the relay mechanics [S-15]. Tool sockets and routing to tools are built [impl: `routing.test.ts`; e2e 5; e2e 4 for a device's `Hub.time`]. A device's request to a domain a tool registered is proven on the host only (§13).

### 7.5 Tool protocol (v1) [impl: `routing.test.ts` "requests to a device", "domain announcements", "device labels", "disconnects", "requests from a device"; `connections.test.ts` "origins"; e2e 1, e2e 5]

- A tool connects to `/tool`. It may introduce itself with `Hub.hello { name }`, which is used in logs.
- **Discovering devices:**
  - `Hub.listDevices` returns `{ deviceKey, name, platform, appId, connected, model, osVersion, simulatorUdid?, avdName?, domains, targets }[]` (labels from `hello`, §4.3; D-11).
  - The hub pushes `Hub.deviceAdded`, `Hub.deviceRemoved` and every device's `Target.*` to every tool, with `device` set.
- **Requests to a device** must carry `device`; without it the hub answers `InvalidParams`.
- **Request ids.** The hub rewrites the request `id` to its own counter on that device's link and maps the response back to the tool's `id`. Several tools can therefore all send `id: 1` to one device. Responses from the device are matched only through this map.
- **Requests from a device** to domains a tool registered with `Hub.registerDomain { name }` go to that tool, with the same id remapping. If no tool registered the domain, the hub answers `TargetUnavailable`.
- **Timeouts:** the hub answers `Timeout` if a device doesn't reply within 10 s, or within 5 s for JS domains (known from `Device.domainAdded`, §5.3), which can be stuck behind a busy JS thread (§6.5). A late reply is dropped. A device's own requests to the hub or tools time out after 10 s on the device.
- **Disconnects:** when a device disconnects, the hub fails its pending requests with `TargetUnavailable` and aborts its relayed channels.
- **Who may connect:** `/tool` accepts only connections whose `Origin` is missing or is localhost, as React Native's proxy does for debuggers ([src] `@react-native/dev-middleware/dist/inspector-proxy/InspectorProxy.js:26-31,369-387`).

### 7.6 Plugin options [impl: `plugin.test.ts` "is a no-op in production and when disabled", "rejects options of the wrong type"; `logFile` in `apps/example/app.json`, used by `scripts/e2e.ts`]

`["nitro-ui-debugger/plugin", { port?: number /* 9230 */, enabled?: boolean /* true */, logFile?: string }]`. With `enabled: false` the plugin injects nothing and starts no hub.

## 8. Third-party modules

### 8.1 The C entry point

```c
typedef struct nd_api_v1 {
  uint32_t version;   // 1
  uint32_t size;      // sizeof(nd_api_v1); later versions only append
  int  (*register_domain)(const char* domain, nd_handler_fn handler, void* user);
  void (*emit)(const char* domain, const char* event, const char* params_json);
  int  (*subscribe)(const char* event, nd_listener_fn listener, void* user);
  void (*call)(const char* method, const char* params_json, nd_result_fn on_result, void* user);
} nd_api_v1;
const nd_api_v1* nitro_debug_api_v1(void);   // exported by our module
```

The v1 struct appends these to what the spike ran [impl: `abi_register_and_unregister`, `abi_subscribe_and_unsubscribe`, `abi_enabled_listener_and_is_enabled`, `abi_versioning_by_size_and_symbol`]:

```c
  int  (*unregister_domain)(const char* domain);                 // 0, or -1 if not registered
  int  (*unsubscribe)(int subscription);
  int  (*is_enabled)(const char* domain);                        // 1 if any tool enabled it (§5.3)
  void (*set_enabled_listener)(const char* domain, void (*fn)(void* user, int enabled), void* user);
```

**Contract** [impl: `abi_strings_are_copied_on_the_way_in_and_checked`, `abi_reply_works_later_from_any_thread_and_only_once`, `abi_user_is_not_touched_after_removal`, `abi_delivery_while_disconnected`, also under TSan; the spike followed it, S-9, S-11]:
- **Strings** are NUL-terminated UTF-8. JSON arguments must be valid JSON. Every pointer passed to a callback is valid only during that call.
- **Replies:** `reply` must be called exactly once, from any thread, sync or async. `reply_ctx` is valid until then.
- **Threads:** handlers and listeners run on the core's routing thread and must not block it. UI work hops to the main thread.
- **Lifetime:** `user` pointers must outlive their registration or subscription.
- **Delivery:**
  - `emit` while disconnected drops the event; events are best effort.
  - `call` while disconnected completes with an error at once.
- **Versions:**
  - Fields are only ever appended. Check `api->size` before using a field added after v1.
  - A breaking change exports a new symbol, `nitro_debug_api_v2`, next to v1.

**Other languages:** Swift modules use the header through a small C target that vendors `nitro_debug.h`. Kotlin-only modules need a small JNI shim. A Kotlin wrapper may come later [design].

Full header: [`nitro_debug.h`](packages/debugger/cpp/NitroDebugger/nitro_debug.h). Every function of the spike's header worked from a third-party module on both platforms [S-9, S-11]:

- **serve** (`ThirdParty.ping`, `.echo`);
- **emit** (`ThirdParty.gotBroadcast`);
- **subscribe** (an event sent to the device; the spike used `Hub.broadcast`, which v1 doesn't define, D-14);
- **call another module on the same device without the network** (`ThirdParty.callLocal` → `HardParty.whoami`);
- **call the hub** (`ThirdParty.callHub` → `Hub.time`).

### 8.2 Optional binding (recommended)

The module vendors `nitro_debug.h` and looks the entry point up at runtime. It has **no link-time or package dependency** on us:

```c
void* symbol = dlsym(RTLD_DEFAULT, "nitro_debug_api_v1");
if (symbol) { const nd_api_v1* api = ((nd_api_v1_getter)symbol)(); api->register_domain("MyLib", handler, NULL); }
```

- `dlsym(RTLD_DEFAULT, …)` found the symbol on both platforms. iOS: `NitroUI.debug.dylib`, where Debug builds put the app's code. Android: `libNitroUIRuntime.so` [S-9].
- Looking in the caller's own image (`dladdr` + `dlopen(RTLD_NOLOAD)`) also worked; keep it as a fallback [S-9].
- A missing version (`nitro_debug_api_v999`) returned `NULL` without harm [S-9]. The fully absent case (app without the debugger) works too: the module has no reference to our symbol [impl: `scripts/e2e-without-debugger.ts`, iOS and Android: the sample's symbol linked, no debugger symbol, alive after 10 s, no `UnsatisfiedLinkError`].
- The binding ran from the module's own startup hook (`+load` / `activityInitializer`), before our socket existed. Registrations are stored and served once connected [S-9].

### 8.3 Hard binding (works, not recommended)

The module links our module directly:

- **iOS:** `.package(path: "../app-<our module name, lowercased>")` in its `Package.swift`. That's the wrapper path the CLI generates ([src] `nitro-ui-cli/src/nativeModules.ts:99`); SwiftPM resolved it [S-10].
- **Android:** `target_link_libraries(<itsLib> <ourLib>)` in its `android/nitro-ui.cmake` [S-10].

Downsides:
- Every app using the module must install the debugger.
- The wrapper name is a CLI convention.
- Our header search path wasn't visible to the dependent SwiftPM package; the spike redeclared the prototype instead [S-10]. A real package would expose `nitro_debug.h` from a target with a public headers path [design].

### 8.4 Required build setup for any module (ours included)

**Android: unreferenced objects are dropped.** The CLI builds each module as a `STATIC` library and links it into `libNitroUIRuntime.so` ([src] `nitro-ui-cli/src/prepareAndroid.ts:107,116`). An object file nobody references is not linked. In [S-2]:
- the third-party JNI functions and `dlsym`-only code were **missing** from the `.so`;
- the app crashed at startup with `UnsatisfiedLinkError … HardStartup.nativeBind()`.

The fix, in the module's `android/nitro-ui.cmake`, which the CLI includes when present ([src] `prepareAndroid.ts:115`):

```cmake
target_link_options(NitroUIRuntime PRIVATE "LINKER:--undefined=Java_com_example_mylib_Startup_nativeBind")
```

Our module forces `nitro_debug_api_v1` the same way [impl: e2e 4 on Android; `android/nitro-ui.cmake` in our package; in the spike it was linked because the session object referenced it, S-2].

**iOS, while developing a module:** the scaffolded `Package.swift` decides whether `cpp/` exists with `FileManager`. SwiftPM cached the manifest from before `cpp/` was added, so its header path was missing until the manifest text changed [S-1]. Published packages ship `cpp/` from the start, so this only bites module authors.

## 9. Release builds

- **Plugin:** a no-op in `production`; no agent in the bundle [S-12].
- **Native code:** compiled only in Debug (`NITRO_DEBUGGER_ENABLED`, set by `DEBUG` on iOS and by `$<CONFIG:Debug>` on Android). In Release `nitro_debug_api_v1` doesn't exist, and third-party lookups return `NULL` [impl: `scripts/e2e-release.ts` "no C ABI, socket or core symbol" on iOS and Android, with Debug controls; `packages/debugger/scripts/test-cpp.sh` "Release: nothing is compiled without DEBUG"].
- **Saved hub URL:** Debug only [impl: `scripts/e2e-release.ts` "makes no connection to the listening hub port", with the Debug app's URL still saved].
- **The module itself still ships in Release,** because it's a normal dependency. Its HybridObjects exist and do nothing. The `activityInitializer` returns at once when the app isn't debuggable (`ApplicationInfo.FLAG_DEBUGGABLE`), since Kotlin code isn't compiled out by a C macro [impl: `scripts/e2e-release.ts` on Android, nothing from the debugger in logcat].
- **Checking it:** a gate script, `scripts/e2e-release.ts`, run by hand; there is no CI yet. `nm` on the Release binary must show no `nitro_debug_api_v1` and no socket code, and the Release bundle must contain no agent [impl: `scripts/e2e-release.ts`].

**Security (Debug):** the hub listens on all interfaces, like the dev server, so physical devices on the LAN can reach it. Tools are limited to localhost origins (§7.5). There is no authentication in v1 [impl: `connections.test.ts` "origins"; all interfaces by default, `plugin/hub.ts:51`].

## 10. Moving into NitroUI core later

Each workaround maps to a small core feature. The wire protocol and `nitro_debug.h` stay frozen, so third-party modules don't change.

| Today (separate package) | In core |
|---|---|
| Hub on its own port; `adb reverse` for that port in the plugin | WebSocket routes on the dev server port, which every device already reaches |
| `argv` check to find the dev server | A `devServer` field in `BundlerPluginContext` |
| `+load` / `activityInitializer` | Explicit calls from `NitroUIAppDelegate` / `NitroActivity` |
| Dev server URL from `DevBundles.getServerURL()` via JS | Read from `DevSession` natively |
| Session destructor marks the end of a runtime | A `JSRuntime` lifecycle hook (allows pausing before `client.js`) |
| `dlsym` lookup | Same symbol, now built in |
| `--undefined` link options | Built-in libraries are referenced by generated code |

## 11. Prior art: React Native 0.85.3

Read in `react-native@0.85.3` and `@react-native/dev-middleware@0.85.3` sources (local bun cache).

- **Device id:**
  - iOS: `sha256("apple-" + identifierForVendor + "-" + bundleId + "-" + fusebox|legacy)` ([src] `React/DevSupport/RCTInspectorDevServerHelper.mm:83-104`).
  - Android: `sha256("android-" + packageName + "-" + ANDROID_ID + "-" …)` ([src] `ReactAndroid/…/devsupport/DevServerHelper.kt:99-121`).
  - Neither uses the simulator UDID or the adb serial, so two instances of one AVD would collide, as [S-8] shows for those inputs.
- **The device socket is owned natively and reused across reloads:**
  - iOS keeps a static dictionary of connections ([src] `RCTInspectorDevServerHelper.mm:135`).
  - Android returns early if a connection exists ([src] `DevServerHelper.kt:208-209`).
- **Device URL:** `/inspector/device?name=&app=&device=&profiling=` ([src] `RCTInspectorDevServerHelper.mm:122`, `DevServerHelper.kt:128`).
- **Proxy:** CDP is wrapped in `{event:"wrappedEvent", payload:{wrappedEvent:"<JSON string>"}}` (double-encoded) ([src] `inspector-proxy/Device.js:268-271`). The proxy polls the device for pages every second ([src] `Device.js:18`). A reconnect with the same id goes through `dangerouslyRecreateDevice` ([src] `Device.js:152`). We use JSON text frames plus binary frames instead, and no polling.
- **Reload survival:** one host-level page per app. On reload the instance and runtime are swapped and the frontend sees `Runtime.executionContextDestroyed` then `Created` ([src] `ReactCommon/jsinspector-modern/InstanceAgent.cpp:59,76`; `HostTarget.cpp:97-102`). Our `Target.destroyed/created` mirrors this.

## 12. Implementation plan

The task breakdown, ownership and acceptance checks for the build are in [`ORCHESTRATION.md`](ORCHESTRATION.md). Summary:

1. Extract simlock's link into a shared package, with the Bun transport adapter. S-15 has a working one, including acknowledgement-based `unsentBytes`.
2. Native core in C++: router, registry, `nitro_debug.h`, real JSON parsing. The spike scans JSON by hand.
3. Platform transports: iOS `URLSessionWebSocketTask`; Android a Kotlin socket or libwebsockets (from `nitro-networking`). Both measure `unsentBytes` by acknowledgement (§5.4). Device-side link in C++, with byte-parity tests against the TypeScript link (S-15 has the harness).
4. Plugin + hub: registry, router, tool endpoint, `adb reverse` of the hub port for each device (follow `adb track-devices`), Bonjour for physical devices.
5. JS agent and session object; JS domain timeouts.
6. Built-in domains for v1: `Device`, `Target`, `Hub`. `Log` and `Screenshot` were deferred; channels are proven end to end by the JS blob fixture (`DeviceCheck.blob`) instead.
7. Documentation for third-party modules (§8), including the Android `--undefined` requirement.

## 13. Not yet verified

Verified on 2026-12-07 and removed from this list: Release builds (§9, `scripts/e2e-release.ts`); an app without the debugger (§8.2, `scripts/e2e-without-debugger.ts`); tool sockets and two tools at once (e2e 5); hub-side JS timeouts (host tests); the device-side C++ link (transcripts, 20 MB bridge, 6 MiB blobs on simulators and an emulator); acknowledgement-based `unsentBytes` on both device transports (e2e 3). Log: `orchestration/e2e-2026-12-07.log`.

- Physical devices: iOS over LAN (the hub is advertised over Bonjour, but nothing on the device browses it yet; devices take the host from the dev server URL); Android over USB and over Wi-Fi without adb.
- Throughput and JSON latency of acknowledgement pacing over high-latency links (Wi-Fi). On emulators only throughput was exercised (6 MiB blobs); JSON latency under bulk load was measured on the host only.
- Android Activity recreation (rotation): the initializer runs again and must not reconnect.
- Two live processes for one `deviceKey` (§4.3) with real devices, such as two copies of one AVD. Proven with fake devices on the host only.
- A real JS thread blocked past the hub's 5 s timeout, and a rejected `callAsync` after a runtime ends, with real Nitro. The host tests use a fake dispatcher.
- A device's request to a domain a tool registered (`Hub.registerDomain`) from a real device. Proven on the host only.
- A channel a tool opens toward a real device. No device-side module reads one in v1; proven on the host only (`a_channel_the_tool_opened_is_accepted_and_read`).
- JS domain handlers that return a `Promise` (§6.4).
- Heartbeat and timeout values (§5.1, §7.5) under real load.
- Hard binding (§8.3) with the shipped package: only the spike built it.

**Accepted limitation:** parallel instances or snapshot copies of one AVD share a `deviceKey`. They stay apart only as `#2`, `#3` suffixes, which aren't stable across restarts. This is the same as React Native (§4).

**Other known limits of v1:**
- Android emulators: about 47 ms per back-to-back request through `adb reverse`, about 2 ms dialing `10.0.2.2` directly (D-14).
- iOS has no time limit per connection attempt; neither platform has a read timeout, so a network that dies silently is noticed only when TCP fails (the hub notices within about 20 s).
- Android dials `ws://` only, not `wss://`.
- No `Log` or `Screenshot` domain (T9 deferred).
- The Release gate is a script run by hand; there is no CI.

---

## Appendix A: Spikes

Code: [`spikes/SpikeApp/Modules/SpikeDebug`](spikes/SpikeApp/Modules/SpikeDebug) (our package: native core, ObjC++, Kotlin, JNI, agent, plugin, hub), [`SpikeThird`](spikes/SpikeApp/Modules/SpikeThird) (optional binding), [`SpikeHard`](spikes/SpikeApp/Modules/SpikeHard) (link-time binding), [`spikes/link`](spikes/link) (link spike). Logs: [`spikes/spike-hub-all.jsonl`](spikes/spike-hub-all.jsonl) (every hub and plugin event), plus the build and run logs in `spikes/`.

Environment: macOS, Xcode 27.2, iOS 27.2 simulators (2 × iPhone 17 Pro, `Spike-A`/`Spike-B`), Android emulator `Pixel_8` API 36 arm64 (two read-only instances), NitroUI 0.4.0 app from `create-nitro-ui@0.4.0`, Bun 1.3.14.

| # | Question | Result | iOS | Android |
|---|---|---|---|---|
| S-1 | Does a module's own `+load` run in a NitroUI app, and when? | Yes, on main, ~100 ms before `didFinishLaunching`; unreferenced `.mm` files still linked | ✅ | n/a |
| S-2 | Does `activityInitializer` run before JS, and is JNI code linked? | Runs first ✅. JNI/`dlsym`-only objects **dropped**: startup crash with `UnsatisfiedLinkError`; fixed with `--undefined` in `nitro-ui.cmake` | n/a | ✅ after fix |
| S-3 | Does a native socket survive JS reloads? | One `connectionId` across generations 1→3; no reconnects | ✅ | ✅ |
| S-4 | Can it connect before JS on a cold start? | Socket open ~80 ms (iOS) / ~350 ms (Android) before the first runtime | ✅ | ✅ |
| S-5 | Can native code detect the end of a runtime? | Session HybridObject destructor; ran 31–108 ms before the next runtime, on a non-JS thread | ✅ | ✅ |
| S-6 | JS subset: JS domains, blobs | Round trips ≤ 13 ms (one 98 ms outlier); JS domain re-registered each generation; 256 KiB blob checksum matched ×3 | ✅ | ✅ |
| S-7 | Native text + binary frames both ways | Binary echo reversed natively (`hello-binary` → `yranib-olleh`) | ✅ | ✅ |
| S-8 | Can the hub tell devices apart? | iOS: `SIMULATOR_UDID` = `simctl` UDID; distinct IDFVs; both sims from `[::1]`. Android: two instances of one AVD share `ANDROID_ID` *and* AVD name; per-serial reversed ports tag them; pid match works too | ✅ | ✅ |
| S-9 | Optional third-party binding via `dlsym` | `RTLD_DEFAULT` and own-image lookups both found the symbol; v999 `NULL`; bound from the module's own startup hook | ✅ | ✅ |
| S-10 | Hard (link-time) third-party binding | SwiftPM sibling-wrapper dependency resolves; Android `target_link_libraries` works | ✅ | ✅ |
| S-11 | Serve / emit / subscribe / call (local and hub) / unknown domain | All behaved as specified | ✅ | ✅ |
| S-12 | Plugin lifecycle, injection, release | See §7.1–7.2; `watchMode` always `false`; Debug native builds run it in development mode; release bundle has no agent | ✅ | ✅ |
| S-13 | Hub restart, `adb reverse` from the plugin | Devices reconnect ~200 ms after the hub returns; hub returns ~4 s after a dev server restart; `adb reverse` exit 0 for each serial | ✅ | ✅ |
| S-14 | Native domains while JS is blocked | JS busy 3 s; native replies in 2 ms; JS requests answered when JS was free | n/a | ✅ |
| S-15 | simlock link: extraction, Bun transport, priority, relay, C++ parity | See Appendix B | Bun | Bun |

## Appendix B: Link spike (S-15)

Code and how to rerun: [`spikes/link/README.md`](spikes/link/README.md). Raw output: `spikes/link/results/q1…q5.txt`. Source: simlock `src/link` at upstream `e2a48daa`, copied unchanged except one test body and `test-websocket.ts` (both marked in the README).

| Question | Verdict | Key numbers |
|---|---|---|
| Extraction | Works, with caveats | Runtime needs 4 files; type-checking also needs trimmed port types. 74/75 simlock link tests pass under `bun test` with a small `vi` shim; the failure is a Bun `Buffer.byteLength` difference. One size-bound test is flaky over real TCP (4 of 16 runs). |
| Bun transport adapter | Works | Text and binary both ways, raw and through the link; 4 MiB channels intact. Server: `getBufferedAmount` + `drain`. Client: `bufferedAmount` is always 0, so `unsentBytes` comes from ping/pong acknowledgement. |
| Priority under load | Works, with caveats | Idle JSON round trip p50 0.3–0.9 ms. Slow reader (20 MB/s): p50 ≈ 0.3 ms. Slow network (20 MB/s): p50 222 ms without acknowledgement, 8 ms with it (table in §5.4). 50 MB hash OK in every run. |
| Relay through a hub | Works | 20 MB intact through 3 processes; id rewritten; `OPEN` before reference; hub holds ≤ 4 MiB + 64 KiB with a slow tool. |
| C++ envelope parity | Works | 335/335 golden vectors byte-identical (`clang++ -std=c++17 -Wall -Wextra`, no warnings); a mutated vector file is caught. |
| Multi-device/tool limits | (read, not run) | See the rules after the diagram in §5.5. |

## Appendix C: Changes in v0.2 (review before implementation)

- **Hub:**
  - Rewrites request ids per device link and maps responses back (§7.5). Without this, two tools sending `id: 1` to one device collide.
  - Tool protocol added: discovery, requests, timeouts, disconnects, localhost-only tools (§7.5).
  - `Domain.enable`/`disable` aggregated per device, with owners told when it changes (§5.3, §8.1).
  - Heartbeat and message size limits (§5.1).
  - Plugin options (§7.6).
- **Device:**
  - `Device.hello` schema with protocol and link versions; `deviceKey` computed on the hub (§4.3, §5.3).
  - JS `emit` added; JS handlers are synchronous in v1 (§6.4).
- **C ABI:** `unregister_domain`, `unsubscribe`, `is_enabled` and `set_enabled_listener` appended before v1 ships, plus the thread, lifetime and versioning contract (§8.1).
- **Plugin:** detects the dev server positively from `argv[1]` (§7.1).
- **Release:** the module still ships, so its HybridObjects and the Kotlin initializer must do nothing; a Release gate added (§9; `scripts/e2e-release.ts`, run by hand, no CI in v1).
- **Packaging:** NitroUI packages are peerDependencies (§3).
- **v1 domains:** `Device`, `Target`, `Log`, `Screenshot` (§12) (`Log` and `Screenshot` later deferred, see C.1).


### C.1 Clarifications during the build

- **Domain announcements (D-8, user decision):** `Device.domainAdded` carries the owner for JS domains; new `Device.domainRemoved { name }`; `Target.*` without domain lists; enables kept by name (§5.3).
- **Protocol payloads the spec left open (T2, D-6; accepted by the user):** `Hub.time` → `{ now }` (ms since the epoch); `Hub.deviceAdded` → the device info, `Hub.deviceRemoved` → `{ deviceKey }`; `Hub.listDevices` `targets` → `{ target: "js", generation, domains }[]` (the hub assembles `domains` from the announcements); `Log.entry` → `{ level, message, timestamp }` with levels `trace`, `debug`, `log`, `info`, `warn`, `error`; `Screenshot.capture` → `{ image: { channel }, format: "png", width, height }`; `Device.state` is an open object.
- **Envelope validation (T2):** ids are safe integers; a field of another message kind is refused, except `result: null` next to an `error`, which counts as absent. A refused message keeps its `id` so the hub can answer it. A `Device.hello` whose `protocol` differs is a version mismatch (4001) whatever its `link` holds. Domain names in `hello` are unique.
- **C ABI contract details (T3):** `reply`'s error text may start with `<Code>: ` to pick the error code (otherwise `Internal`); `on_result`'s `error_message` is always `<Code>: <text>`. A `call` to a domain on this device needs no connection; any other `call` while disconnected fails at once (§8.1 "Delivery"). C ABI domains are version 1. The core answers `<Domain>.enable`/`disable` itself; handlers never see them.
- **JS `sendBlob` (D-9, user decision):** only inside a JS domain handler; returns the channel index for the reply; throws elsewhere (§6.4).
- **Announcement ordering (T3, D-10):** when a runtime ends, its `Device.domainRemoved` messages go out at once, before a running handler finishes and before `Target.destroyed`; a newer runtime's `Target.created` and `Device.domainAdded` may arrive in between, so the hub keys domains by name and must not assume adjacency. A socket opened while a runtime is ending hears nothing of that runtime: every socket that saw a runtime's `Target.created` also sees its `Target.destroyed`, and no other socket does. A request whose domain name is malformed gets `MethodNotFound`.
- **Hub forwarding (T8, D-11):** the hub forwards a message's original text and rewrites only `id`, `device`, `target` and `channels`. When a message repeats a top-level member, the hub validates and routes on the last copy and forwards only that copy. When a device's `#2` key moves back to its base key, tools get `Hub.deviceRemoved` then `Hub.deviceAdded`; a later `disable` sent to the old key still reaches the moved subscription.
- **Blob channels (T4, D-12):** a device ends and stops a blob channel right after writing it (`END`, then `STOP`), so its slot frees without the reader ending its side. The device holds the `STOP` until the JSON message that names the channel has gone out, so the frame order is `OPEN`, JSON, `STOP`, `DATA…`, `END`. A tool must not `close()` a blob channel's writable side; it is already stopped. The 65th device channel isn't queued: `openChannel`/`sendBlob` fail at once, because the reply names the channel immediately. A platform transport that can't ping logs an error, since bulk data stops without acknowledgements.
- **Deferred domains (T9, user decision):** v1 has no `Log` or `Screenshot` domain. The names stay reserved, and their payload types stay in `packages/protocol`, unused.

Behaviour of v1 where the sections above are silent (accepted in the task reviews). Paths are under `packages/`.

- **Tool domains:** `Hub.registerDomain` refuses a reserved name, and a name another tool holds, with `InvalidParams` (`debugger/plugin/hub.ts:804-809`).
- **Events with channels:** the hub relays one only when it has exactly one recipient, and drops it when there are none or several (`debugger/plugin/hub.ts:716-722`).
- **Waiting for a channel slot:** the hub waits up to 20 s for a free slot on the destination, then the message fails with `TargetUnavailable` (`debugger/plugin/relay.ts:7`, `hub.ts:517-519`).
- **JSON queue bound:** the hub keeps at most 8 MiB of unacknowledged JSON per peer. Past that it drops the message, and a request waiting on it fails with `Internal` (`debugger/plugin/hub.ts:79,498`). Error replies and device state have 1 MiB more (`debugger/plugin/peer.ts:25`).
- **Same process, new socket:** a new socket from the same `processId` and identity replaces the old one, at most once per heartbeat window (`debugger/plugin/hub.ts:637-657`).
- **`connected`** in `Hub.listDevices` is always `true`: the hub forgets a device when its socket closes (`debugger/plugin/device-state.ts:80`).
- **`Hub.hello`** is accepted as a request or an event (`protocol/src/domains.ts:147`, `debugger/plugin/hub.ts:750`).
- **`Device.state`** returns `{ connected, connectionId, processId, generation, domains: { name, version, kind: "native" | "js" }[], enabled: string[], pendingCalls }` (`debugger/cpp/core/Core.cpp:409`). Tools should still treat it as an open object.
- **Oversized requests:** a request over 1 MiB gets an `InvalidParams` reply from the device instead of timing out (`debugger/cpp/core/Core.cpp:451`).
- **JS error codes:** a JS handler picks the error code with a `<Code>: ` prefix on the message it throws, as C handlers do; otherwise `Internal` (`debugger/cpp/session/JsSession.cpp:122`).
- **C `subscribe`** hears only events from the hub, not what other modules `emit` on the device (`debugger/cpp/core/Core.cpp:754`).
- **C `call`** can't send `enable`/`disable` to a domain on this device: it fails with `MethodNotFound` (`debugger/cpp/core/Core.cpp:793`).
- **Missing `stableId`:** without `identifierForVendor` or `ANDROID_ID`, the device creates a random id, saves it and reports that (`debugger/cpp/apple/NitroDebuggerLoader.mm:37`, `debugger/android/src/main/java/com/margelo/nitro/app/nitrodebugger/NitroDebuggerStartup.kt:57`).
- **Android `name`:** the system's `device_name` setting, else the model (`NitroDebuggerStartup.kt:69`, same folder).
- **No `wss://` on Android:** its client has no TLS (`WebSocketConnection.kt:311`, same folder).

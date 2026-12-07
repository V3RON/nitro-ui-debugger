# Deviations and clarifications

Decisions the orchestrator made that don't change wire, ABI or tool-visible behaviour. Anything that does needs the user's OK first (ORCHESTRATION §8).

## D-1 (T0): link and protocol are workspace packages for now
SPEC §3 puts `link/` and `protocol/` inside the `nitro-ui-debugger` package as subpath exports. During the build they live in `packages/link` (`nitro-ui-debugger-link`) and `packages/protocol` (`nitro-ui-debugger-protocol`), both `private`, so each has its own tests and owner. How they ship (bundled into `nitro-ui-debugger` exports or published separately) is decided before release, in T11. No runtime difference.

## D-2 (T0): header path
The C ABI header lives at `packages/debugger/cpp/NitroDebugger/nitro_debug.h` (SPEC §3), so third parties include `<NitroDebugger/nitro_debug.h>`. The rest of the core is in `cpp/core/`. T3 owns both.

## D-3 (T0): host tests live outside `cpp/`
SwiftPM compiles everything under the module's `cpp/` into the app. Host-only tests and harnesses go in `packages/debugger/test/cpp/`, never under `cpp/`.

## D-4 (T0): Debug-only compile switch
Every native translation unit of the core is wrapped in `#if NITRO_DEBUGGER_ENABLED`, defined in `cpp/core/nd_config.h`: `1` when `DEBUG` is defined (SwiftPM defines it in Debug), unless already set. Host tests define it to 1. T6 makes sure Android Debug defines it. This implements SPEC §9.

## D-5 (T0): example app wiring
`apps/example` (create-nitro-ui 0.4.0) depends on `nitro-ui-debugger: workspace:*` and lists `node_modules/nitro-ui-debugger` in `app.json` `modules`. Bun workspaces are declared once at the root (`packages/*`, `apps/*`). The CLI's wrapper for the debugger is `.nitro/native/app-nitrodebugger`.

## D-6 (T2): payloads the spec left open
T2 filled the payloads §5.3 and §7.5 don't define (listed in SPEC Appendix C.1). `Log.entry` and `Screenshot.capture` shapes accepted by the user on 2026-12-07, together with the rule that v1 defines no domains besides `Device`, `Target`, `Hub`, `Log` and `Screenshot`. The `Hub.*` shapes fill silences in the tool protocol; flagged to the user, not yet confirmed. `deviceKey` is exported from `nitro-ui-debugger-protocol/device-key`, not the main entry, because it needs `node:crypto` and the main entry must load in the app's JS runtime.

## D-7 (T1): the Bun server transport closes a socket that dropped a message
Bun's server `send()` silently drops a message over `backpressureLimit`. The transport then terminates the connection, since a link with a hole in its stream can't go on; the peer sees its socket close. T8 must set `backpressureLimit` explicitly, above the most JSON it queues for one peer. The adapter also exposes `onPong` and `heartbeat()` so the hub builds the §5.1 heartbeat on the same socket, and it re-asks an acknowledgement ping when the peer answers a newer ping instead (RFC 6455 lets a peer answer only the newest).

## D-8 (user decision, 2026-12-07): domain announcements and enables by name
Wire change approved by the user before the T3 freeze. Every domain registered after `hello` is announced with `Device.domainAdded { name, version, target?, generation? }`; JS domains carry `target: "js"` and `generation`, so the hub can apply the 5 s JS timeout and list domains per runtime. A newer runtime registering a known name moves the domain. New `Device.domainRemoved { name }` for native `unregister_domain` and for each JS domain dropped when its runtime ends (before `Target.destroyed`). `Target.created`/`destroyed` carry `{ target, generation }` only. The device accepts `enable`/`disable` for any valid domain name, registered or not; enables are cleared on socket drop and the hub re-sends them after every `hello`. SPEC §5.3 and Appendix C.1; `packages/protocol` types updated. The `Hub.*` shapes of D-6 were accepted by the user at the same time.

## D-9 (user decision, 2026-12-07): JS `sendBlob` belongs to a reply
`sendBlob(ArrayBuffer): number` is valid only while a JS domain handler runs. Native code copies the bytes, opens a channel for that handler's response, and returns its index; the handler writes `{ "channel": <index> }` in its JSON and the core lists the channel in the response's `channels[]`. Outside a handler it throws. This replaces the spike's fire-and-forget binary frame, which doesn't fit the link (§5.5: devices open channels only in reply to a tool's request). SPEC §6.4 and Appendix C.1.

## D-10 (T3): announcement ordering rules
Accepted in review T3-r2; they clarify D-8 without changing any message. (1) A dying runtime's `domainRemoved` messages go out at once, before a running handler finishes and before `Target.destroyed`; a newer runtime's `Target.created`/`domainAdded` can come in between, so the hub keys domains by name. (2) A socket opened while a runtime ends never hears of it; `Target.created`/`destroyed` pair up per socket. (3) A malformed domain name in a request gets `MethodNotFound`. SPEC Appendix C.1. The hub (T8) must tolerate (1).

## D-11 (user decision for the labels, 2026-12-07): device labels for tools; hub hardening (T8 review r1)
- `DeviceInfo` (`Hub.listDevices`, `Hub.deviceAdded`) gains `model`, `osVersion`, and optional `simulatorUdid` / `avdName` from `hello`, so tools can match a device to its simulator or emulator (§4.3). Approved by the user; additive.
- The hub forwards a message's original text and rewrites only the envelope fields (`id`, `device`, `target`, `channels`); it never re-serializes payloads (§7.4).
- `/device`, like `/tool`, refuses a present `Origin` that isn't localhost. Native devices send none. Not a wire change for real devices.
- Bonjour service type for the hub: `_nitroui-debug._tcp`. iOS (T5) uses the same type, including in `NSBonjourServices` if needed.

## D-12 (T4): blob channels free their slot; STOP follows the naming message
Accepted in review T4-r2. A blob channel is ended and stopped by the device right after writing, so a reader that never ends its side holds no slot (without this, one connection could send only 64 blobs). The device holds the `STOP` until the JSON message naming the channel has been sent: `OPEN`, JSON, `STOP`, `DATA…`, `END`. No frame or field changed; the TS transcripts still match. Follow-ups: T9 makes the hub start relay pipes only after the naming reply is queued (and keeps the reviewer's scratch test as a regression test); T11 tells tool authors not to `close()` a blob's writable side. Also: the 65th device channel fails at once instead of waiting (§5.5), and a platform transport without `sendPing` logs an error.

## D-13 (T10a): app modules are workspace members; the sample's domain has no vendor prefix
Accepted in review T10a-r1.
- The root `workspaces` gains `apps/*/Modules/*`. The CLI resolves `nitro-core` from each module's folder, and Bun installs a package's dependencies only for workspace members. This mirrors what the CLI's module scaffold does for an app.
- The sample's domain is `Sample`, with no vendor prefix (`SPEC-GAP`). Real third-party modules use one (for example `MMKVStorage`); T11 says so in the third-party guide.
- The Android initializer returns at once unless the app is debuggable, as §9 prescribes for ours.

## D-14 (user decision, 2026-12-07): `Hub.broadcast` dropped; emulator latency kept; v1 is workspace-only
- `Hub.broadcast` is gone from SPEC §5.3 and §8.1 and from `packages/protocol`. The spec never said who sends it or with what params, and the hub never sent it. A tool can send any event to one device, and `subscribe` receives it. The `subscribe` comment in `nitro_debug.h` (and the sample's vendored copy) no longer names it; no declaration changed, so the ABI is the same. The core's tests still use the name as an arbitrary event.
- Android emulator latency stays a known limit in v1: about 47 ms for back-to-back requests through `adb reverse`, about 2 ms dialing `10.0.2.2` (orchestrator's measurement). No spec change.
- D-1 is closed: v1 is used from this repository. `packages/link` and `packages/protocol` stay private workspace packages; nothing is publishable to npm yet. Publishing is later work.

## D-15 (user decision, 2026-12-07): two-way heartbeat at 2 s
Both sides notice a dead WebSocket in about 6 s. The device pings the hub at least every 2 s (acknowledgement pings count) and closes its socket after 3 intervals with no pong, then reconnects as usual. The hub's heartbeat drops from 5 s to 2 s, still closing after 3 missed pongs. No wire change; SPEC §5.1 and §6.2 change. Trade-off accepted: an app paused at a native breakpoint for more than about 6 s drops off and reconnects on resume, with a new `connectionId`. Built in T13, which also adds a per-attempt connect timeout on iOS.

## D-16 (user decisions, 2026-12-07): docs direction; SPEC out of the repository
- The project is positioned as "the universal debugger backend for NitroUI libraries"; README follows Rozenite's structure, credited to @V3RON, no company names.
- `SPEC.md` is removed from the repository (`353cc8f`); a copy is kept outside it for the orchestration. Docs no longer cite spec sections. Code comments still cite `§` numbers from it.
- Physical devices are treated as working in the docs.
- T13 no longer edits `SPEC.md` or `docs/`; the orchestrator adds its doc lines after it merges.

- Licence: MIT for the whole repository (user, 2026-12-07), `LICENSE` added in `ed22d94`; simlock code in `packages/link` keeps its own MIT notice.

## D-17: One package for libraries (user, 2026-12-07)
No separate client package. Libraries using the JS API or the new Swift and Kotlin APIs list `nitro-ui-debugger` as a peer dependency; the app installs it. Reason: the NitroUI CLI builds native code only for the app's direct dependencies, so a client package would still need installing by the app. The C header with `dlsym` stays for libraries that want no dependency. Task: T15.

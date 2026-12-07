Verdict: CHANGES_REQUIRED

Final holistic review of `main` at `789b17c` (ORCHESTRATION §11). One major finding, and it is about public-repo hygiene, not code: three kinds of spike log hold local paths, the local user name and the adb public key. The code, the tests and the device evidence pass. Fixing the hygiene finding takes a mechanical commit by the orchestrator, with no delegate. After that commit and the SPEC update in the section "SPEC.md updates" below, v1 meets the definition of done.

Checks rerun (host only, on `789b17c`; no devices, no native app builds):
- `bash packages/debugger/scripts/test-cpp.sh` → pass. "All checks passed." Covers plain, leaks, ASan+UBSan and TSan (117 tests in each), `nitro_debug.h` as C99, link fixtures matching `packages/link`, symbols, "Release: nothing is compiled without DEBUG" and "the Release HybridDebugSession refers to nothing in the core".
- `bun test packages` → pass: 250 pass, 1 skip (the known Bun `utf8Length` lone surrogate), 0 fail, 251 tests in 23 files.
- `bash docs/examples/run.sh` → pass: "All docs checks passed.", exit 0. That includes ThirdPartySample `run.sh` ("All checks passed.", and `check.ts` 8 pass against `host_device`).
- `tsc --noEmit` with TypeScript 5.9.3 (`packages/debugger/node_modules/.bin/tsc`) → exit 0 for each of: `packages/protocol`, `packages/link`, `packages/debugger`, `packages/debugger/plugin`, `scripts/e2e.tsconfig.json`, `apps/example`, plus `packages/debugger/test/hub` and `packages/debugger/test/device`.
- Hygiene: `git ls-files` grep for absolute paths, user names, emails and tokens; `git log` for trailers and authors. Results are in finding 1 and in §5.
- Device evidence: `orchestration/e2e-2026-12-07.log`, judged in §6.

Findings (most severe first):
- [major] spikes/link/q1-extract.ts:15; spikes/spike-hub-all.jsonl:260,261,285,288; spikes/spike-hub.jsonl:260,261,285,288; spikes/spike-hub-ios.jsonl:260,261,285,288; spikes/emulator-5554.log:16,48,60; spikes/emulator-5556.log:16,48,60; spikes/ios-build-baseline.log:17270,17310,17311,17540,17635,17834,17845; spikes/ios-build-spike.log:621,661,662,891,986,1185,1196; spikes/ios-build-spike-b.log:414,454,455,684,779,978,989
  - Defect: tracked files hold:
    - absolute local paths: `<tmp> and `/var/folders/rx/…`;
    - the local account name: `USER=`, `INSTALL_OWNER=`, `ALTERNATE_OWNER=`, `/tmp/android-<user>/`;
    - the machine's adb public key: `androidboot.qemu.adb.pubkey=…` and "Sending adb public key".
  - Failure scenario: all of it came in with T0 (`f4cb118`) and is on `origin/main`, so it is public now. ORCHESTRATION §3 says "commit no absolute local paths … no device logs that aren't from throwaway simulators or emulators". The emulator logs are from the user's own AVD with the user's adb key, not from a throwaway one. None of it is a secret (an adb public key grants nothing), but it identifies the machine and its owner.
  - Fix, in a new commit (§3 forbids rewriting `main`):
    - In those 9 files, replace the paths with `~/…` or `<tmp>/…` and the account name with `<user>`.
    - Replace both adb key lines with `<adb public key>`.
    - Afterwards, `git ls-files -z | xargs -0 grep -nIE '<user>|/var/folders|/private/tmp|adb\.pubkey|adb public key'` should print nothing outside `orchestration/reviews`.
  - Ask the user whether the history should also be cleaned (a rewrite and force-push of a public repo). That is the user's call. Otherwise, record it as accepted.
  - Spec: ORCHESTRATION §3.
- [minor] SPEC.md:3,7-12,34,64,66,148,202,218,354,365,423,442,479,521 — Stale text. The marks table has no `[impl]` row for §11 to use. The spec still says:
  - draft v0.2;
  - `link/` and `protocol/` inside the package;
  - `Log`/`Screenshot` as v1 domains;
  - adb polling as the current behaviour;
  - "tool sockets and routing to tools are [design]";
  - the header link points at the spike;
  - the no-debugger case is `[untested]`;
  - a "CI gate", though no CI exists (§9: `scripts/e2e-release.ts` is run by hand).

  Failure scenario: a reader takes the spec as the description of what shipped (README.md:22 calls it "The design"). Exact replacements are in "SPEC.md updates" below. Spec: ORCHESTRATION §11.
- [minor] SPEC.md:598-607 (Appendix C.1) — Several tool-visible or module-visible behaviours that reviews accepted are recorded only in code `SPEC-GAP` comments. C.1 does not record them:
  - `Hub.registerDomain` refuses reserved names and names held by another tool with `InvalidParams` (plugin/hub.ts:804-809).
  - An event that names channels goes to exactly one subscriber, and is dropped when there are none or several (plugin/hub.ts:716-722).
  - The hub waits up to 20 s for a free channel slot, then answers `TargetUnavailable` (plugin/relay.ts:7, hub.ts:517-519). §5.5:218 says only "waits".
  - The hub keeps at most 8 MiB of JSON queued per peer and drops past that with `Internal` (plugin/hub.ts:79,498). §5.5:220 gives no number.
  - A new socket from the same `processId` replaces the old one, at most once per heartbeat window (plugin/hub.ts:637-657).
  - `connected` is always `true` (plugin/device-state.ts:80).
  - `Hub.hello` is accepted as a request or an event (protocol/src/domains.ts:147, hub.ts:750).
  - The shape of `Device.state` (cpp/core/Core.cpp:409).
  - An oversized request to the device gets an error reply and is not left to time out (Core.cpp:451).
  - A JS handler picks the error code with a `<Code>: ` prefix, as C handlers do (cpp/session/JsSession.cpp:122).
  - C `subscribe` hears only events from the hub, not other modules' `emit` (Core.cpp:754).
  - A C `call` can't send `enable`/`disable` (Core.cpp:793).
  - The `stableId` fallback when IDFV or `ANDROID_ID` is missing (cpp/apple/NitroDebuggerLoader.mm:37, NitroDebuggerStartup.kt:57).
  - Android's `name` source (NitroDebuggerStartup.kt:69).
  - No `wss://` on Android (WebSocketConnection.kt:311).

  Failure scenario: someone who writes a second hub or device against SPEC.md alone diverges on these points. Fix: add them to C.1 as clarifications (each one fills a silence and none changes a frozen message). Mention them in the final report, since ORCHESTRATION §8 routes tool-visible gaps to the user. Spec: §5.3, §5.5, §7.5, §8.1, C.1.
- [nit] orchestration/e2e-2026-12-07.log:2-4 — The saved `e2e.ts` and `e2e-release.ts` runs used `--skip-build`. T10-r1:142-147 asked for the final run without it. The header says the apps came from a full run on the same `main` just before, and that only `scripts/` changed since, which holds: `756819b` and `c2399e8` touch only `scripts/`. So the evidence is sound, but that full run's output isn't saved. The header also lists the runs as 1, 2, 3, while the timestamps show the without-debugger run (16:51) before the Release run (16:58). Neither affects validity. A sentence in the final report is enough.
- [nit] orchestration/STATUS.md:30,33 — "about 13 GB", then "Disk 11 GB free". The e2e log and `df -h ~` now show about 146 GB free. The final report must give the disk state (§11), so take it from `df` at the time of the report. `apps/example/.nitro/e2e` is already deleted.
- [nit] scripts/e2e-release.ts:116-120 (c2399e8) — On iOS the Debug control no longer looks for yyjson, so the Release gate's yyjson pattern has no positive control on iOS. That's harmless, because the core, C ABI and socket patterns all have controls and would catch a Release build that kept the debugger. A comment saying the iOS yyjson check is best-effort would be accurate.
- [nit] scripts/e2e.ts:194-195,212 — Still open from T10-r1. The two tools never send the same id to the same device, but the line "80 requests with the same ids from 2 tools" reads as if they did. The proof of id rewriting is the host test `routing.test.ts` "two tools sending the same id each get their own response", and the SPEC update below cites that test, not the e2e line.

Spec gaps: accept all 53 `SPEC-GAP` markers on `main`. Each was accepted in its task review, and none contradicts SPEC or a deviation. The tool- and module-visible ones should be recorded in C.1 (minor finding 3).

---

## 1. Spec conformance, section by section

| SPEC | On `main` | Where | Proof |
|---|---|---|---|
| §1 one connection per app, shared by tools | yes | hub `plugin/hub.ts`, transports `cpp/apple`, `android/` | e2e 1, 5 |
| §3 package, module name `NitroDebugger`, plugin export, header path, peerDependencies | yes, but `link`/`protocol` are workspace packages (D-1, D-14) | `packages/debugger/package.json:6-10,23-27`, `cpp/NitroDebugger/nitro_debug.h` | e2e builds; T10a/T11 reviews. Spec text stale (minor 2) |
| §4.2 identity (IDFV, `SIMULATOR_*`, `ANDROID_ID`, `ro.boot.qemu.avd_name`) | yes | `NitroDebuggerLoader.mm:39-67`, `NitroDebuggerStartup.kt:38-77` | e2e 1 (UDIDs and `avdName Pixel_8` in the log) |
| §4.3 `deviceKey` on the hub, labels, `processId`, `connectionId`, `#2` rule | yes | `protocol/src/device-key.ts`, `hub.ts:597-668` | `device-key.test.ts` vectors; `connections.test.ts` "duplicate keys" (8 tests); e2e 1 (distinct keys, no `#`), 6, 7 |
| §5.1 `/device`, `/tool`, text = JSON, binary = envelope, heartbeat 5 s × 3, 1 MiB / 16 MiB / 1009 | yes | `hub.ts:208-295`; `Types.hpp:18-20`; `WebSocketConnection.kt:19`; `NitroDebuggerSocket.mm:163` | "closes a device after 3 missed pongs, and only that one"; "closes with 1009 above 16 MiB"; `messages_are_at_most_one_mebibyte`, `frames_over_16_mebibytes_close_the_socket` |
| §5.2 envelope, kinds, ids per sender, routing by domain, `TargetUnavailable`, `channels[]`, raw params | yes | `protocol/src/validate.ts`, `Core.cpp:440-480`, `rewrite.ts` | `validate.test.ts`; `requests_are_routed_by_domain_and_params_stay_exact`; `payloads.test.ts` (byte for byte); `routing_errors` |
| §5.3 `Device.hello` schema and 4001 | yes | `Hello.cpp:25-46`, `hub.ts:573-611` | `hello_is_the_first_message_and_lists_native_domains`; "closes with 4001 on a version mismatch and logs both versions" |
| §5.3 announcements (D-8, D-10), enables by name, aggregation | yes | `Core.cpp:120-140,394-410,880-900`; `device-state.ts`; `hub.ts:821-887` | e2e 2 (order `domainRemoved → destroyed → created → domainAdded`, same `connectionId`, 2 reloads × 2 platforms); "enable aggregation" (5 tests); `a_domain_can_be_enabled_before_anyone_registers_it`; e2e 3/4 enable/disable |
| §5.3 domains: `Device`, `Target`, `Hub` | yes | as above; `Hub.*` in `hub.ts:779-817` | routing tests; e2e 4 `Sample.hubTime` |
| §5.3 `Log`, `Screenshot` | **no** (T9 deferred by the user) | types only, `protocol/src/domains.ts:116-138` | not a finding; SPEC text must say so (minor 2) |
| §5.4 envelope, odd/even numbering, OPEN before JSON, credit 4 MiB, 64 channels, priority lane, ack-based `unsentBytes` | yes | `packages/link` (verbatim simlock), `cpp/link/*` | `the_envelope_matches_the_335_golden_vectors`; `the_link_replays_the_typescript_transcripts`; `bridge.test.ts` (20 MB both ways); `unsent_is_what_the_peer_has_not_acknowledged`, `a_ping_without_a_payload_records_the_count_when_it_goes_out`; e2e 3: 6 MiB blobs on iOS and Android, which can't pass 256 KiB without working acks |
| §5.5 relay, routing map, 64 slots, 30/60 s timers, devices open channels only in reply, text bound, one dispatcher, link close fails channels | yes (D-12 refines it) | `relay.ts`, `hub.ts:490-525`, `DeviceLink.cpp:126,186` | `channels.test.ts` (8 tests); `relay-order.test.ts`; `channels_belong_to_a_request_from_the_current_socket`; `a_device_has_at_most_64_channels_open`; e2e 3 "100 of 100 blobs on one socket" |
| §6.1 `+load`/`didFinishLaunching`, `activityInitializer` once per process, connect before JS | yes | `NitroDebuggerLoader.mm:89-115`, `NitroDebuggerStartup.kt:24-55` | e2e 7: iOS `Target.created(1)` 127 ms after the connection, Android 457 ms |
| §6.2 socket survives reloads, 2 s reconnect | yes | `NitroDebuggerSocket.mm:24,201`, `HubSocket.kt` | e2e 2 (same `connectionId`), e2e 6 (all 3 reconnect after a hub restart) |
| §6.3 agent: one session on `globalThis`, `DevBundles.getServerURL()`, connect ignored if same URL; destructor → `Target.destroyed` | yes | `src/agent.ts`, `src/session.ts`, `JsSession.cpp` | `agent.test.ts`; `connect_asks_the_connector_unless_already_connected_to_the_url`; e2e 2 |
| §6.4 JS subset: `registerDomain`, `emit`, `sendBlob` reply-only (D-9), copies | yes | `DebugSession.nitro.ts`, `JsSession.cpp:120-160` | e2e 3 (round trip, `enabledChanged` event, blobs); `send_blob_outside_a_handler_throws`; `a_blob_from_a_js_handler_outlives_its_runtime` |
| §6.5 threads; hub JS timeout | yes | `RoutingThread.cpp`; `hub.ts:527-529` | `abi_callbacks_run_on_the_routing_thread`; "a JS domain times out after 5 s, a native one after 10 s, and late replies are dropped" |
| §7.1 hub only when `argv[1]` is `dev.ts`, retry on a taken port, `unref`, production no-op | yes | `plugin/index.ts:56-58,98-107`; `hub.ts:183-206` | "recognises the dev server by argv[1], with either separator"; "starts one hub per process, and only in the dev server"; "retries a taken port every 2 s and logs it"; "does not keep a process alive"; e2e-release "no agent and no fixture" |
| §7.2 entry injection, exact module, inlined config | yes | `plugin/index.ts:117-140` | "adds the agent to the exact entry only, with its config, and runs it first" |
| §7.3 `adb reverse` with `track-devices`; Bonjour | yes; Bonjour is advertised but nothing on the device browses it (physical devices take the host from the dev server URL) | `plugin/adb.ts`, `plugin/bonjour.ts` | "adb reverse" (4 tests), "Bonjour" (2 tests); e2e Android connects through the plugin's reverse. Bonjour on a device: unverified (§13) |
| §7.4 registry, router, relay, payloads never parsed (D-11) | yes | `hub.ts`, `rewrite.ts` | `payloads.test.ts`, `rewrite.test.ts` |
| §7.5 tool protocol (listDevices + labels, pushes, `device` required, id remapping, registerDomain, timeouts, disconnects, Origin) | yes | `hub.ts:742-817` | "requests to a device", "domain announcements", "device labels", "disconnects", "requests from a device", "origins"; e2e 5 |
| §7.6 options `port`, `enabled`, `logFile` | yes | `plugin/index.ts:18-22,60-73,98-104` | "is a no-op in production and when disabled"; "rejects options of the wrong type"; docs "app.json holds options the plugin accepts" |
| §8.1 C ABI exactly as specified, contract | yes, field for field (`nitro_debug.h:78-118`) | `cpp/core/CApi.cpp` | the 21 `abi_*` tests; ThirdPartySample `present`/`absent`; e2e 4 (register, emit, `call`→hub, enabled listener on 3 devices) |
| §8.2 optional binding via `dlsym`, registration before the socket | yes | `apps/example/Modules/ThirdPartySample` | e2e 4; `e2e-without-debugger.ts` on iOS and Android; `abi_serves_a_c_module_that_bound_with_dlsym_before_the_socket_existed` |
| §8.3 hard binding | not built in v1 (spike only); docs warn against it | — | S-10 only |
| §8.4 `--undefined` for our symbols | yes | `android/nitro-ui.cmake:10-20` | T10a Android check (`llvm-nm -D`); e2e 4 on Android; e2e-release Android control |
| §9 Release: plugin no-op, native code compiled out, saved URL Debug-only, Kotlin early return, gate | yes; the gate is a script, not CI | `nd_config.h`, `nitro-ui.cmake:5`, `NitroDebuggerStartup.kt:26` | e2e-release (both platforms, every control `ok`, no `skip`); test-cpp "Release: nothing is compiled without DEBUG" |
| §9 security: all interfaces, localhost tools | yes | `hub.ts:51,85-104` | "origins" tests (both paths) |

Nothing that SPEC requires for v1 is missing, apart from the T9 domains the user deferred. Nothing contradicts SPEC or D-1…D-14. The §5.5 "a 65th `openChannel` waits" became "fails at once" on the device (D-12, C.1) and "waits up to 20 s" on the hub (not yet in C.1, minor 3).

## 2. Cross-task seams

I checked each seam on both sides. No mismatch found.

- **Message names:** `Device.hello/state/domainAdded/domainRemoved` and `Target.created/destroyed`. The C++ side (`Hello.cpp:45`, `Core.cpp:128,132,402,894`), the hub (`device-state.ts:28`), the protocol types (`domains.ts:157-167`) and the docs all agree. `Hub.broadcast` is gone everywhere except SPEC.md:427, which mentions it historically (D-14), and the vendored header matches the original byte for byte.
- **Shapes:**
  - `hello`: the builder (`Hello.cpp:27-45`) emits exactly the fields `validateHello` requires, with optional `simulatorUdid`/`avdName` left out when absent. `DeviceInfo` copies them only when present (`device-state.ts:85-86`).
  - `domainAdded`: `target:"js"` and `generation` for JS only (`Core.cpp:127`), which is what `device-state.ts:53-59` expects.
- **Error codes:** the C++ list is `Types.cpp:9-17`, the TS one `constants.ts:35`, the same five. The `<Code>: ` prefix rule is the same for C and JS handlers.
- **Timeouts:**
  - Hub: 10 s, or 5 s when `isJsDomain` (from `domainAdded`).
  - Device: 10 s for its own calls (`Core.cpp:819`, `DEVICE_REQUEST_TIMEOUT_MS`).
  - Reconnect: 2 s on both platforms.
  - Heartbeat: 5 s × 3.
- **Size limits:** 1 MiB JSON (`Types.hpp:18`, `constants.ts:27`, JS reply check `JsSession.cpp:136-140`), 16 MiB frames with 1009 (core, Kotlin, iOS `maximumMessageSize`, hub).
- **Channel rules (D-12):** the device holds `STOP` until the naming JSON is sent (`DeviceLink.cpp:126`). The hub starts pipes only after `sendText` queued the JSON (`hub.ts:513`). Both are pinned by tests (`a_stop_waits_for_the_message_that_names_its_channel`, `relay-order.test.ts`). The 64-slot limit is the same constant on both sides, `the_constants_are_the_typescript_link_s`.
- **Announcement order (D-8, D-10):** the hub keys domains by name and tolerates a new runtime's `created`/`domainAdded` between `domainRemoved` and `destroyed` (`device-state.ts:34-60`). e2e 2 asserts the order on real devices.
- **Enables:** the core clears them on socket drop. The hub re-sends after every `hello` (`hub.ts:606-609`), also for domains not registered yet. e2e 6 then shows `Sample.tick` restarting only after `enable`.
- **Device keys (D-11):** `sha256(platform:stableId:appId)[0:40]` on the hub only. IDFV and `ANDROID_ID` come from the platforms. The labels match §7.5 and e2e 1.
- **Release seam:** `NITRO_DEBUGGER_ENABLED` is set by `DEBUG` on iOS and by `$<CONFIG:Debug>` on Android. The `--undefined` options are Debug-only too, so Release links with no reference to a missing symbol. e2e-release proves this on both platforms.

## 3. Open items from the reviews and STATUS

Fixed or closed on `main` (verified): T1 minors (bd90e8a), T2 minors plus 2 nits (5563dc8; `trace` level, unique hello domains), T3-r2 listener guard (`an_older_runtime_cannot_take_a_newer_runtimes_enabled_listener`), T4-r2 relay order (T10), T5 blob byte compare, T6 JNI lookups, T7-r2 nits (`JsSession.cpp:61` guard, the reconnect test keys on `Request::connection`, size check before `open` at `JsSession.cpp:134-140`), T8-r2 late disable on a moved key (`hub.ts:870-875`), T10 minors 1–3, T10a debuggable early return, T11 minors (header comment via D-14, `llvm-nm` path, docs rerun after T10: passes here).

Still open. None needs fixing before v1. The ones marked *limit* belong in the docs' known limits, where they already are, or in the new §13:
- *Limit:* T5 minor, no per-attempt connect timeout on iOS (`NitroDebuggerSocket.mm:123,150`). Matters only for unreachable hosts (physical devices). Already in docs/README.md:259.
- *Limit:* T6 nit, no read timeout on either platform (`WebSocketConnection.kt:102`). In docs/README.md:261.
- *Limit:* the Android emulator's 47 ms back-to-back latency through `adb reverse` (D-14). In docs/README.md:258.
- Nits, fine to leave:
  - T1: `connect` has no timeout/`AbortSignal` (`bun-ws.ts:239-250`); README check command uses `bunx tsc` (`packages/link/README.md:72`, resolves 7.0.2); two pre-listener queues; `events` public; `Buffer.byteLength` vs `utf8Length`.
  - T2: lax method-name tail (`validate.ts:41-44`); ids ≤ 0 accepted; `Hub.time` params typed `undefined` (`domains.ts:149`).
  - T3-r2: an old runtime's listener hears changes until it ends; the `subscribe` overflow guard is untested.
  - T4-r2: `sendText` parses outgoing JSON while a channel is unnamed (performance).
  - T5/T6: "lost" log repeats every 2 s after a 4001; IDFV comment wording (`NitroDebuggerLoader.mm:37-39`); `sendBinary` copy; RFC 6455 upgrade header check and invalid close codes echoed (Kotlin); fragment buffer kept; `socket-check.ts` "one connection" assertion.
  - T8-r2: same-process twin swaps after a blip (edge of an edge); a mid-request key move puts the new key on replies (documented in PROTOCOL.md:161); a repeated `channels` member.
  - T10: same-id phase (nit 4 above); unguarded module-scope `registerDomain` in `apps/example/src/debug/fixture.ts:10` (docs show the guarded form); bare `adb` in `e2e-release.ts:237,249` and `e2e-without-debugger.ts:215`; "stop the dev server" printed twice.
  - T10a: `hubTime` can't tell the clocks apart on a simulator (the host test proves it); fault coverage; wall-clock tick tests; the `dladdr` fallback is untested on macOS.
  - T11: `MethodNotFound` row wording (PROTOCOL.md:76: the domain picks its own code, as line 81 says); "`#2` for a while" wording; lenient `Error: ` prefix in a docs test.

If one is worth ten minutes before tagging v1: the README check command in `packages/link/README.md:72`. It's the one open item that sends a reader to the wrong TypeScript.

## 4. SPEC.md updates (§11)

### 4.1 Add the mark

Add a row to the table at SPEC.md:7-12: `| **[impl]** | Built and proven by a test or the end-to-end run named next to it. |`. Change line 3 to: "Status: v1, 2026-12-07. Implemented on `main`; the build's own changes are in Appendix C.1."

### 4.2 `[design]` → `[impl]`, with the proof

| SPEC line | Claim | Proof to cite |
|---|---|---|
| 57 | one package `nitro-ui-debugger` | `packages/debugger`; e2e builds |
| 66 | protocol types | `packages/protocol` (workspace package, D-1/D-14); `types.test.ts`, `validate.test.ts` |
| 74 | NitroUI packages as peerDependencies | `packages/debugger/package.json:23-27` (a declaration; no test) |
| 101 | `deviceKey` from `hello`, `stableId` = IDFV / `ANDROID_ID` | `device-key.test.ts`; hub "computes the device key from hello"; e2e 1 |
| 103 | `processId` per process | e2e 6 "same processId, new connectionId"; e2e 7 "new processId" |
| 108 | both alive → `#2` and a warning | `connections.test.ts` "keeps two live devices with one key as the key and #2, over reconnect cycles" (fake devices) |
| 116 | `/device`, `/tool` | e2e 1, 5 |
| 120 | heartbeat 5 s, close after 3 missed pongs | `connections.test.ts` "closes a device after 3 missed pongs, and only that one" |
| 121 | 1 MiB / 16 MiB / 1009 | "closes with 1009 above 16 MiB"; `messages_are_at_most_one_mebibyte`; `frames_over_16_mebibytes_close_the_socket` |
| 134, 135, 139 | route by domain, ids per sender, raw params | `requests_are_routed_by_domain_and_params_stay_exact`; `payloads.test.ts` |
| 147 | `Hub.listDevices`, `deviceAdded`/`Removed`, `registerDomain` | `routing.test.ts` "domain announcements", "device labels", "requests from a device"; e2e 1 |
| 150 | registering twice fails, -1 | `abi_register_and_unregister`; `domain_names_are_checked_and_unique` |
| 152 | each domain has a version | `hello_is_the_first_message_and_lists_native_domains`; C and JS domains are version 1 (C.1) |
| 154 | `hello` first on every socket | `hello_is_the_first_message_and_lists_native_domains`; e2e 1 |
| 167 | announcements (D-8) | e2e 2; `a_runtime_that_ends_removes_its_domains_before_it_is_destroyed`; `native_domains_registered_after_hello_are_announced` |
| 174 | enable aggregation, owners told, hub drops unsubscribed events | `routing.test.ts` "enable aggregation" (5 tests); `enable_and_disable_are_tracked_and_the_owner_is_told_of_changes`; e2e 3/4 |
| 191 | link version in `hello`, mismatch refused | "closes with 4001 on a version mismatch and logs both versions" |
| 202 | iOS `sendPing` with the byte count recorded when the ping goes out (`[design, untested]`) | `a_ping_without_a_payload_records_the_count_when_it_goes_out`; e2e 3: 1 MiB and 6 MiB blobs on two iOS simulators (bulk past 256 KiB needs acks) |
| 219 | devices open channels only in reply | `channels_belong_to_a_request_from_the_current_socket`; D-9 `send_blob_outside_a_handler_throws` |
| 220 | hub bounds JSON for a slow tool | `connections.test.ts` "drops past the queue bound with a log line, and tells a waiting request" (8 MiB, C.1) |
| 275 | initializer runs once per process | `NitroDebuggerStartup.kt:28` (code only; Activity recreation stays unverified, §13) |
| 304 | JS `emit` | e2e 3 (`DeviceCheck.enabledChanged` awaited in `device-check.ts:157`); `events_are_emitted_for_the_runtime_and_dropped_while_disconnected` |
| 319 | native handlers on the routing thread | `abi_callbacks_run_on_the_routing_thread` |
| 323 | hub `Timeout` for JS domains | "a JS domain times out after 5 s, a native one after 10 s, and late replies are dropped" |
| 340 | positive `argv[1]` check; port retry every 2 s | "recognises the dev server by argv[1], with either separator"; "retries a taken port every 2 s and logs it" |
| 354 | follow `adb track-devices` | `plugin.test.ts` "adb reverse" (4 tests); e2e Android through the plugin. Reword: "The plugin follows `adb track-devices` and reverses the hub port for each device." |
| 365 | tool sockets and routing to tools | `routing.test.ts`; e2e 5; e2e 4 `Sample.hubTime` (device → hub). Device → tool-registered domain: host only ("requests from a device"; docs "catalog-tool.ts answers a request from a device") |
| 367 | §7.5 as a whole | the `routing.test.ts` describes above; e2e 1, 5 |
| 380 | §7.6 options | "is a no-op in production and when disabled"; "rejects options of the wrong type"; e2e (`logFile` in `apps/example/app.json`) |
| 400 | appended C ABI fields | `abi_register_and_unregister`, `abi_subscribe_and_unsubscribe`, `abi_enabled_listener_and_is_enabled`, `abi_versioning_by_size_and_symbol` |
| 409 | the contract | `abi_strings_are_copied_on_the_way_in_and_checked`, `abi_reply_works_later_from_any_thread_and_only_once`, `abi_user_is_not_touched_after_removal`, `abi_delivery_while_disconnected`; TSan |
| 469 | our module forces `nitro_debug_api_v1` | `android/nitro-ui.cmake:10-20`; T10a Android check (`llvm-nm -D`); e2e 4 on Android |
| 476 | native code compiled only in Debug | `e2e-release.ts` "no C ABI, socket or core symbol" on iOS and Android, with Debug controls; test-cpp "Release: nothing is compiled without DEBUG" |
| 477 | saved hub URL Debug-only | `e2e-release.ts` "the app runs and makes no connection to the listening hub port … with ws://localhost:9230/device still saved" |
| 478 | Kotlin initializer returns when not debuggable | `e2e-release.ts` Android "nothing from the debugger or the sample in 7911 logcat lines" |
| 479 | Release gate | `scripts/e2e-release.ts` (all checks and controls `ok`). Reword "a CI gate" to "a gate script, run by hand; there is no CI yet" |
| 481 | security | `connections.test.ts` "origins"; `hub.ts:51` (all interfaces) |

Stay `[design]`: line 421 (Kotlin wrapper later), line 455 (public header target for hard binding; not built).

### 4.3 Other stale text

- Line 34: replace "[S-9; an app without the debugger at all is in §13]" with "[S-9; `scripts/e2e-without-debugger.ts`, impl]".
- Lines 64, 66: "`packages/link` (`nitro-ui-debugger-link`) and `packages/protocol` (`nitro-ui-debugger-protocol`), private workspace packages in v1 (D-1, D-14)".
- Line 148: "`Log`, `Screenshot` | — | Reserved names, with payload types in `packages/protocol`; not implemented in v1 (T9 deferred by the user). `Network` and `ViewTree` are reserved names with nothing defined." Add `hello` (tools, request or event) to the `Hub` row on line 147.
- Line 218: "A 65th `openChannel` on the hub waits up to 20 s, then the message fails with `TargetUnavailable`; a device fails its 65th at once (D-12)."
- Line 423: point "Full header" at `packages/debugger/cpp/NitroDebugger/nitro_debug.h`.
- Line 442: replace "[untested]" with "[impl] `scripts/e2e-without-debugger.ts`, iOS and Android: the sample's symbol linked, no debugger symbol, alive after 10 s, no `UnsatisfiedLinkError`".
- Line 521 (§12 item 6): "Built-in domains for v1: `Device`, `Target`, `Hub`. `Log` and `Screenshot` were deferred; channels are proven end to end by the JS blob fixture (`DeviceCheck.blob`) instead."
- Line 595 (App. C): keep it as history, adding "(later deferred, see C.1)".
- C.1 additions: the list in minor finding 3, plus "T9 deferred (user): no `Log`/`Screenshot` in v1".

### 4.4 Proposed §13 text

```
## 13. Not yet verified

Verified on 2026-12-07 and removed from this list: Release builds (§9, `scripts/e2e-release.ts`); an app
without the debugger (§8.2, `scripts/e2e-without-debugger.ts`); tool sockets and two tools at once (e2e 5);
hub-side JS timeouts (host tests); the device-side C++ link (transcripts, 20 MB bridge, 6 MiB blobs on
devices); acknowledgement-based `unsentBytes` on both device transports (e2e 3). Log:
`orchestration/e2e-2026-12-07.log`.

- Physical devices: iOS over LAN (the hub is advertised over Bonjour, but nothing on the device browses
  it yet; devices take the host from the dev server URL); Android over USB and over Wi-Fi without adb.
- Throughput and JSON latency of acknowledgement pacing over high-latency links (Wi-Fi). On emulators
  only throughput was exercised (6 MiB blobs); JSON latency under bulk load was measured on the host only.
- Android Activity recreation (rotation): the initializer runs again and must not reconnect.
- Two live processes for one `deviceKey` (§4.3) with real devices, such as two copies of one AVD. Proven
  with fake devices on the host only.
- A real JS thread blocked past the hub's 5 s timeout, and a rejected `callAsync` after a runtime ends,
  with real Nitro. The host tests use a fake dispatcher.
- A device's request to a domain a tool registered (`Hub.registerDomain`) from a real device. Proven on
  the host only.
- A channel a tool opens toward a real device. No device-side module reads one in v1; proven on the
  host only (`a_channel_the_tool_opened_is_accepted_and_read`).
- JS domain handlers that return a `Promise` (§6.4).
- Heartbeat and timeout values (§5.1, §7.5) under real load.
- Hard binding (§8.3) with the shipped package: only the spike built it.

**Accepted limitations:**
- Parallel instances or snapshot copies of one AVD share a `deviceKey`. They stay apart only as `#2`,
  `#3` suffixes, which aren't stable across restarts. This is the same as React Native (§4).
- Android emulators: about 47 ms per back-to-back request through `adb reverse`, about 2 ms dialing
  `10.0.2.2` directly (D-14).
- iOS has no time limit per connection attempt; neither platform has a read timeout, so a network that
  dies silently is noticed only when TCP fails (the hub notices within about 20 s).
- Android dials `ws://` only, not `wss://`.
- No `Log` or `Screenshot` domain (T9 deferred).
- The Release gate is a script run by hand; there is no CI.
```

## 5. Public repo hygiene

- Tracked files: see major finding 1. The other matches are fine:
  - `~/…` paths in spike logs, `apps/example` and the reviews: allowed by §3.
  - yyjson's upstream author email in its licence and headers: required by the licence.
  - "© Szymon Chmal" in ORCHESTRATION.md:12 and `orchestration/briefs/T1.md`: the MIT notice of simlock.
  - Test-only hostnames and IPs (`192.168.1.4`, `mac.local`, `Acme.local`).
  - `apps/example/android/app/debug.keystore` and `spikes/SpikeApp/android/app/debug.keystore`: identical to the CLI template's (`sha1 c35d81ed…`, same as `nitro-ui-cli/android/project/app/debug.keystore`), so public already.
  - The e2e log's UDIDs: throwaway simulators, deleted.

  No tokens, private keys or `.env` files.
- `git log`: 101 commits, all authored and committed by the configured identity. No `Co-Authored-By`, "Generated with", Claude or Anthropic trailers.

## 6. Definition of done (ORCHESTRATION §11)

| Item | State |
|---|---|
| T0–T11 merged, each with a `PASS` review | **Met**, with T9 deferred by the user. T1–T8, T10a, T10, T11 have PASS reviews on file. T0 is the orchestrator's setup task and has no review by design. |
| `scripts/e2e.ts` passes on 2 iOS simulators and 1 Android emulator; output in `orchestration/e2e-<date>.log` | **Met.** All 7 assertions `ok` on Debug-E2E-A/B and Pixel_8, then `PASSED`. The run used `--skip-build` on apps built from the same `main` (nit 1). |
| Release gate passes on iOS and Android | **Met.** Every check and every control is `ok`, with no `skip`: symbols, bundle, the Debug app dials the saved URL, the Release app makes no connection. |
| Final holistic review passes | **Not yet.** One hygiene major; see the verdict. |
| `SPEC.md` updated: `[design]` → `[impl]`, §13 | **Not yet.** The list is in §4 above. |
| Short report to the user | **Not yet.** It should cover the hygiene history question, the C.1 additions (tool-visible), the deferred T9, the accepted limits, and disk state from `df`. |

Verdict: CHANGES_REQUIRED. The code, the tests and the device evidence meet the spec. Two things remain: scrub local paths, the user name and the adb key from 9 spike logs (and ask the user about history), then make the SPEC update in §4.

Summary: v1 on `main` implements SPEC end to end. Every host check reruns green, the device log proves the e2e, Release and no-debugger claims, and no cross-task seam disagrees. The one blocker to done is public-repo hygiene in the T0 spike logs, plus the planned SPEC update.

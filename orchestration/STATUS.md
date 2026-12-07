# Status

Last update: 2026-12-07. **Orchestration running.** Repo: https://github.com/V3RON/nitro-ui-debugger (public; the orchestrator pushes `main` after each merge).

## Next step

Wave 2: T1, T2, T3 merged (wire + ABI frozen). Wave 2 done: T1–T4, T7, T8 merged. Wave 3: T5 (iOS) merged. Next: T6 (Android), T10a sample module merged (orchestrator runs its device checks after T6). Wiring T7↔T4 happens at the T4 merge. At the T4/T7 merges, wire T7's `BlobSink` to T4's blob helper. Then wave 3: T5 → T6 (devices, one at a time).

## Tasks

| Task | State | Branch | Delegate | Review round | Note |
|---|---|---|---|---|---|
| T0 | done | main | orchestrator | n/a | bun install + nitro-ui prepare OK; deviations D-1…D-5 |
| T1 | done | main | `wave1-T1-r0`; reviewer `rev-T1-r1` | 1 | PASS (reviews/T1-r1.md); orchestrator fixed 2 minors (bd90e8a: ping re-ask, onPong/heartbeat); D-7; merged |
| T2 | done | main | `wave1-T2-r0`; reviewer `rev-T2-r1` | 1 | PASS (reviews/T2-r1.md); orchestrator fixed 3 minors + 2 nits (5563dc8); merged |
| T3 | done | main | `wave1-T3-r0`, fixer `wave1-T3-r1fix`; reviewers `rev-T3-r1`, `rev-T3-r2` | 2 | PASS r2 (reviews/T3-r2.md); orchestrator fixed listener guard; D-10; merged. **C ABI, wire format and `protocol: 1` frozen** (additive changes only) |
| T4 | done | main | `wave2-T4-r0`, fixer `wave2-T4-r1fix`; reviewers `rev-T4-r1`, `rev-T4-r2` | 2 | PASS r2 (reviews/T4-r2.md); D-12; merged with JS sendBlob wired. T9 follow-up: hub relay pipes start after the naming reply is queued |
| T5 | done | main | `wave3-T5-r0`; reviewer `rev-T5-r1` | 1 | PASS (reviews/T5-r1.md); orchestrator fixed the blob byte compare; merged. Follow-ups: per-attempt connect timeout (physical devices, T11 note); example app.json must register the plugin (T10) |
| T6 | merged | main | `wave3-T6-r0`; reviewer `rev-T6-r1` | 1 | review r1 PASS (reviews/T6-r1.md); minor fixed at merge (each JNI lookup checked; `@DoNotStrip` on methods C++ calls). Nits left open (T11 may note): upgrade check skips `Upgrade`/`Connection` headers; invalid peer close codes echoed; 'lost' log repeats after a 4001; no read timeout (as iOS); fragment buffer kept. Latency ~46 ms back to back on the emulator: our socket sets TCP_NODELAY and the hub is ~2 ms on loopback; suspected Nagle + delayed ACK on the adb reverse hop; orchestrator confirms with `ws://10.0.2.2:9230/device` during the T10a Android check |
| T7 | done | main | `wave2-T7-r0`, fixer `wave2-T7-r1fix`; reviewers `rev-T7-r1`, `rev-T7-r2` | 2 | PASS r2 (reviews/T7-r2.md); merged. `sendBlob` throws until wired to T4 (BlobSinkWiring.cpp, 3 steps); at wiring also: guard empty `abort` in `~ReplyChannels`, use `Request::connection` in the reconnect test, size check before opening channels (r2 nits). Old NitroDebugger placeholder → T5 |
| T8 | done | main | `wave2-T8-r0`, fixer `wave2-T8-r1fix`; reviewers `rev-T8-r1`, `rev-T8-r2` | 2 | PASS r2 (reviews/T8-r2.md); orchestrator fixed late disable on a moved key; merged |
| T9 | deferred (user, 2026-12-07) | | | | |
| T10a | merged | task/T10a-sample | `wave3-T10a-r0`; reviewer `rev-T10a-r1` | 1 | review r1 PASS; minor fixed at merge; root workspaces gained `apps/*/Modules/*`. **iOS device check passed** (2026-12-07, own simulator, deleted): `tools/check.ts --udid` all ok at first launch, after a JS reload and after a hub restart; one registration log line per process. `Hub.time` from the device is proven by the host `present` test (simulator and hub share the host clock). **Android device check passed** (2026-12-07, Pixel_8 `-read-only`, killed): `llvm-nm -D` on the APK's library shows `nitro_debug_api_v1` and `ThirdPartySampleStartup_nativeBind`; `tools/check.ts --avd Pixel_8` all ok, before and after a JS reload; one registration line in logcat; no `UnsatisfiedLinkError` |
| T10 | merged | main | `wave4-T10-r0`; reviewer `rev-T10-r1` | 1 | review r1 PASS (reviews/T10-r1.md). Minors 1–3 fixed at merge: the Release gate fails when a control can't run (`--no-controls` to skip), every symbol pattern that applies must match in the Debug control (ObjC pattern widened), nothing starts after clean-up began. Minor 4 accepted (assertion 7 timing can only false-FAIL). Nits open. Docs' T10 markers resolved. **Final runs on `main` passed (2026-12-07):** `e2e.ts` all 7 assertions on 2 iOS sims + 1 emulator; `e2e-release.ts` with every control; `e2e-without-debugger.ts`. Log: `orchestration/e2e-2026-12-07.log`. Two orchestrator merge fixes were themselves broken and fixed during these runs (clean-up guard blocked clean-up commands, 756819b; iOS control required yyjson, c2399e8) |
| T14 | merged | main | `wave6-T14-r0`; reviewer `rev-T14-r1` | 1 | review r1 PASS (reviews/T14-r1.md); minor (import line) and 4 nits fixed at merge; the open-lambda snippet nit left for T15, which rewrites THIRD_PARTY.md |
| T13 | merged | main | `wave6-T13-r0`, fixer `wave6-T13-r1fix`; reviewer `rev-T13-r1` | 1 + fix | review r1 PASS; fix round took minors 1 (one ping in flight) and 2 (1 s before the freeze); orchestrator checked the diff (no r2). e2e passed (devices close 7.0 s, hub 8.0 s after freeze); orchestrator widened the window to 9 s, added the slow-link limit and heartbeat lines to the docs. Release gate deferred to T15 |
| T15 | merged | main | `wave7-T15-r0`; reviewer `rev-T15-r1` | 1 | review r1 PASS (reviews/T15-r1.md). Minors fixed at merge: Kotlin probes one native call before declaring itself available (no device run of that line); docs and API comments say to answer every request (an unanswered one stays in memory). Nits open: CLI wrapper naming, Kotlin host test skip, `internal` |
| T16 | in progress | task/T16-cli | `wave8-T16-r0` | | CLI for users and agents: devices, domains, call, watch |
| T11 | merged | main | `wave4-T11-r0`; reviewer `rev-T11-r1` | 1 | review r1 PASS (reviews/T11-r1.md); minor 3 fixed at merge (where to find the library for `llvm-nm`). T10 markers resolved after the T10 merge; docs checks pass. `Hub.broadcast` dropped, latency kept as a limit, D-1 closed as workspace-only (user, D-14). Accepted: a second `registerDomain` in one runtime throws |

## Machine

- Free disk at last check: about 146 GB on 2026-12-07 (minimum for native builds: 8 GB).
- Devices in use: T13 fix round 1 (`wave6-T13-r1fix`) holds the device session.
- **Final holistic review:** r1 CHANGES_REQUIRED (reviews/final-r1.md), fixed; **r2 PASS** (reviews/final-r2.md); its two doc nits fixed. **v1 done** per ORCHESTRATION §11; report sent to the user. Open for the user: whether to rewrite git history to drop the old spike-log content.
- Dev server: not running.

## Decisions on record

- **Two device sessions at once (user, 2026-12-07):** replaces "one native build or device session at a time". The e2e ports (8081 dev server, 9230 hub) are fixed, so runs that need them take turns: check they're free first, and never kill another agent's process. Builds, simulators and `-read-only` emulators can run side by side.

- **No Hermes debugger / CDP.** Too slow.
- **Ships as a separate package.** Can move into core later (SPEC §10).
- **Device identity matches React Native** (SPEC §4). Parallel copies of one AVD sharing a key is an accepted limitation; the hub keeps both as `#2` rather than flapping.
- **Device receiving is native-first;** JS gets a subset (SPEC §6.4).
- **Third-party modules bind optionally** through `dlsym` and the C ABI (SPEC §8).
- **Android emulator latency (user, D-14: kept as a known limit):** Measured by the orchestrator (2026-12-07, `Sample.ping` through the hub): via `adb reverse` 47 ms median back to back, 6 ms spaced 100 ms apart; with the app dialing `ws://10.0.2.2:9230/device` directly, 1.9 ms back to back. The `adb reverse` hop causes it (Nagle plus delayed ACK), not our code. Options: emulators dial `10.0.2.2` (a §7 change: the plugin's `adb reverse` would then matter only for USB devices), or the link stops sending acknowledgement pings when no bulk data waits (a §5.4 change). Both are spec changes, so they need the user.
- **T9 deferred (user, 2026-12-07):** no `Log` or `Screenshot` domains for now. The E2E (T10) builds on the third-party sample module (`Sample`) and the JS blob fixture instead of a screenshot channel. T9's other follow-up, starting hub relay pipes only after the naming reply is queued, moves to T10. The `Log.entry` / `Screenshot.capture` shapes stay in `packages/protocol` unused.
- **Domains in v1 (user, 2026-12-07):** define only the foundation domains: `Device`, `Target`, `Hub`, plus `Log` and `Screenshot` for T9's end-to-end proof. Nothing else (no `Network`, `ViewTree` or extra built-ins); those names stay reserved only. T2's `Log.entry` / `Screenshot.capture` shapes accepted.
- **JS `sendBlob` (user, 2026-12-07, D-9):** only inside a JS handler; returns the channel index for the reply.
- **Device labels for tools (user, 2026-12-07, D-11):** `DeviceInfo` adds `model`, `osVersion`, `simulatorUdid?`, `avdName?`.
- **Models:** implementer Sonnet 5.5 at effort high; reviewer Opus 5.5 at effort high.

## Open questions for the user

None. Q1 (domain announcements → D-8, owner tagged on the wire) and the `Hub.*` shapes (accepted) were answered on 2026-12-07.

Verdict: PASS

Final holistic review, round 2 (ORCHESTRATION §11), of `main` at `bb79d2f`. During the review `e0b61e3` landed; it changes only `orchestration/STATUS.md`, so every result below holds for `e0b61e3` too. The round 1 major is fixed in the tree, and so are both minors and the nits that needed a change. SPEC.md now describes v1: every `[impl]` citation I checked points at a test, file or e2e assertion that exists, and C.1 matches the code it cites. All host checks rerun green. There are no blockers, majors or minors, only three nits.

Checks rerun (host only, no devices, no native app builds):
- `bash packages/debugger/scripts/test-cpp.sh` → pass, exit 0. Plain, leaks, ASan+UBSan and TSan each print "117 tests passed", then "symbols", "Release: nothing is compiled without DEBUG" and "DebugSession bindings", then "All checks passed."
- `bun test packages` → pass, exit 0: 250 pass, 1 skip (the known Bun `utf8Length` lone surrogate), 0 fail. 251 tests across 23 files.
- `bash docs/examples/run.sh` → pass, exit 0: "All checks passed." then "All docs checks passed." That includes ThirdPartySample `present`/`absent` (8 tests each) and `check.ts` (8 pass).
- `packages/debugger/node_modules/.bin/tsc --noEmit -p scripts/e2e.tsconfig.json` (TypeScript 5.9.3) → exit 0. Also exit 0 for `packages/protocol`, `packages/link`, `packages/debugger`, `packages/debugger/plugin`, `apps/example`, `packages/debugger/test/hub` and `packages/debugger/test/device`.
- `git status --short` was empty after all runs, so the checks leave the tree clean.
- Hygiene greps and `git log` scans: see §3.

Findings (most severe first):
- [nit] ORCHESTRATION.md:9. The sources table still says "`SPEC.md` (v0.2)", while SPEC.md:3 now says "v1". This file belongs to the orchestrator, and nothing depends on the label. Spec: ORCHESTRATION §1.
- [nit] SPEC.md:603 (Appendix C, history). It still says "a Release CI gate added (§9)". §9 (SPEC.md:482) and §13 (SPEC.md:549) correctly say the gate is a script run by hand and that there is no CI. Line 605 got a "(later deferred, see C.1)" note. A matching "(a script run by hand in v1, §9)" here would stop a skimming reader from looking for CI. Spec: App. C.
- [nit] orchestration/e2e-2026-12-07.log:125. The saved run predates T12's rewording of assertion 5, so it still prints "80 requests with the same ids from 2 tools". The log is a historical record and should stay as it is. SPEC cites `routing.test.ts` "two tools sending the same id each get their own response" for id rewriting (SPEC.md:138), not this line, so no claim rests on it. Mention it in the final report next to round 1's `--skip-build` nit. Spec: §13.

Spec gaps: accept. T12 changed no `SPEC-GAP` marker. The tool- and module-visible ones that round 1 listed are now recorded in C.1 (see §2.4).

---

## 1. Round 1 findings

| Round 1 finding | State | Evidence |
|---|---|---|
| [major] local paths, account name and adb key in 9 spike files | **Resolved in the tree** | `307749d` replaces them with `<tmp>`, `<user>` and `<adb public key>` in all 9 files (diff read line by line). The required grep is clean outside `orchestration/reviews` (§3). The history still holds the old content; the user decides about that separately, so it isn't a finding. |
| [minor] stale SPEC text | **Resolved** | The `[impl]` row is in the marks table (SPEC.md:11) and line 15 explains the citation forms. The status line reads v1 (SPEC.md:3). `link`/`protocol` are described as private workspace packages (SPEC.md:67,69). `Log`/`Screenshot` are reserved and deferred (SPEC.md:151,524,548,618). The text says `adb track-devices` (SPEC.md:357), and tool routing is built (SPEC.md:368). The header link is `packages/debugger/cpp/NitroDebugger/nitro_debug.h` (SPEC.md:426, file exists). The no-debugger case is `[impl]` (SPEC.md:37,445). The gate is described as a script run by hand (SPEC.md:482). The only leftover is App. C history (nit 2). |
| [minor] accepted behaviours missing from C.1 | **Resolved** | All 15 entries are at SPEC.md:620-636, plus "Deferred domains" at :618. Each one checked against its code in §2.4. |
| [nit] e2e log used `--skip-build`; run order | **Open, for the report** (as round 1 proposed) | The log header (lines 2-3) still says so. It's a sentence for the final report, not a code change. |
| [nit] STATUS disk figures | **Resolved** | STATUS.md says about 146 GB. `df -h ~` now reports 146 Gi free. |
| [nit] e2e-release yyjson control comment | **Resolved** | scripts/e2e-release.ts:116-117: "On iOS yyjson is best-effort …". This changes no behaviour. |
| [nit] e2e assertion 5 wording | **Resolved** | scripts/e2e.ts:212 now prints "requests from 2 tools with the same ids, to two devices; every reply to its sender". That's accurate: each tool sends ids 1…n to both simulators. |
| (§3, "worth ten minutes") `packages/link/README.md` `bunx tsc` | **Resolved** | The README now uses `packages/link/node_modules/.bin/tsc`, which exists and reports `Version 5.9.3`. |

The three T12 follow-ups (README, e2e-release comment, e2e wording) change only comments and strings. `git diff 789b17c HEAD -- scripts` has three changed lines, none of them logic. `bb79d2f` changes a comment in `plugin/bonjour.ts` and the §5.5 diagram's device key, which is now a hex prefix and so the real format.

## 2. SPEC.md

### 2.1 `[impl]` citations

41 `[impl` marks. I checked every citation.

- **C++ test names** (all 25 `snake_case` names in SPEC): each matches exactly one `TEST(...)` under `packages/debugger/test/cpp/`. Examples: `send_blob_outside_a_handler_throws` (`session/session_test.cpp:373`), `a_ping_without_a_payload_records_the_count_when_it_goes_out` (`link/link_device_test.cpp:639`), `a_channel_the_tool_opened_is_accepted_and_read` (`link_device_test.cpp:439`), `abi_delivery_while_disconnected` (`abi_test.cpp:504`).
- **Quoted host test titles** (21 distinct, in `connections.test.ts`, `plugin.test.ts`, `routing.test.ts` and `system.test.ts`): each exists as an `it(...)` or `describe(...)` title in the named file. For example, "keeps two live devices with one key as the key and #2, over reconnect cycles" is at connections.test.ts:90, "two tools sending the same id each get their own response" at routing.test.ts:9, "reverses the hub port for each device that appears" at system.test.ts:59 and "registers the hub with dns-sd on macOS and stops with it" at system.test.ts:112.
- **Files cited without a title** (`device-key.test.ts`, `types.test.ts`, `validate.test.ts`, `payloads.test.ts`): all exist (`packages/protocol/test/…`, `packages/debugger/plugin/test/payloads.test.ts`).
- **e2e assertions:** the numbering 1-7 matches the `check("<n> …")` labels in `scripts/e2e.ts`. I checked each cited claim against the assertion's body:
  - e2e 6 checks the same `processId` with a new `connectionId`; e2e 7 checks a new `processId` with `generation === 0` on connect. Both back SPEC.md:106.
  - e2e 3 waits for `DeviceCheck.enabledChanged` (`device-check.ts:157`), which the fixture `emit`s (`fixture.ts:30`). That backs SPEC.md:307.
  - e2e 1 covers Android connecting through the plugin's `adb reverse` (SPEC.md:357).
  - e2e 4 on Android needs the forced `nitro_debug_api_v1` (SPEC.md:472).
- **Release-gate strings:** "no C ABI, socket or core symbol" (e2e-release.ts:105), "makes no connection to the listening hub port" (:177, :227) and the logcat check (:232-239) all exist. So does test-cpp.sh's "Release: nothing is compiled without DEBUG" (:84).
- **Other cited paths:** `apps/example/app.json` `logFile` (:9), `android/nitro-ui.cmake`, `NitroDebuggerStartup.kt:28` (the `if (started) return` guard) and `plugin/hub.ts:51` all exist and say what SPEC says.

### 2.2 Remaining `[design]` marks

Four remain, and each one is justified:
- SPEC.md:77, the peerDependencies. They're declared in `packages/debugger/package.json:23-27` (checked), but nothing tests how they resolve in an app outside the workspace, and v1 is workspace-only (D-14). Keeping `[design]` and saying "no test" is honest.
- SPEC.md:278, the once-per-process guard. The guard exists, but Activity recreation never ran, and §13 lists it.
- SPEC.md:424, a Kotlin wrapper. Not built.
- SPEC.md:458, a public-headers target for hard binding. Not built (§8.3); §13 lists it.

Each `[untested]` mark (SPEC.md:98, 312, 313, 358) has its line in §13, as the marks table requires.

### 2.3 §13 against the e2e log

The log (`orchestration/e2e-2026-12-07.log`, 303 lines, now tracked) supports every "verified" claim in SPEC.md:529:
- **Release:** both platforms, every check and control `ok` (lines 231-259).
- **Without the debugger:** iOS and Android, `PASSED` (lines 275-303).
- **e2e 5:** two tools, 40/40 per simulator (lines 124-125).
- **6 MiB blobs on simulators and an emulator:** e2e 3 on iOS A, iOS B and Android (lines 51, 73, 95).
- **e2e 2, 6, 7:** the cited orders and figures (127 ms / 457 ms) are present.
- No `FAIL` or `skip` line anywhere.

The "not yet verified" list and the known limits agree with STATUS and D-14: 47 ms vs 2 ms latency, no per-attempt connect timeout on iOS, no read timeout, Android `ws://` only, no `Log`/`Screenshot`, no CI.

### 2.4 C.1 against the code

Every entry at SPEC.md:622-636 matches its cited code:

| Entry | Code | Holds |
|---|---|---|
| `Hub.registerDomain` refuses reserved or taken names with `InvalidParams` | `plugin/hub.ts:804-809` | yes |
| An event with channels goes to exactly one recipient, else it's dropped | `hub.ts:716-722` | yes (a warning for several) |
| Waits 20 s for a slot, then `TargetUnavailable` | `relay.ts:7` (`CHANNEL_OPEN_TIMEOUT_MS = 20_000`), `hub.ts:517-519` | yes |
| 8 MiB JSON bound, `Internal`; reserved +1 MiB | `hub.ts:79,498`, `peer.ts:24,63` | yes (counted as unacknowledged in `Peer.sendText`) |
| Same `processId` replaces at most once per heartbeat window | `hub.ts:637-657` | yes |
| `connected` is always `true` | `device-state.ts:80-82` | yes |
| `Hub.hello` as a request or an event | `protocol/src/domains.ts:147`, `hub.ts:750` | yes |
| `Device.state` shape | `Core.cpp:409-430` | yes, field for field |
| Oversized request → `InvalidParams` | `Core.cpp:451-452` | yes |
| JS `<Code>: ` prefix | `JsSession.cpp:122-124` (`failureFromText`) | yes |
| C `subscribe` hears hub events only | `Core.cpp:754` | yes (SPEC-GAP comment) |
| C `call` can't send `enable`/`disable` to a local domain → `MethodNotFound` | `Core.cpp:793-797` | yes |
| Missing `stableId` → a saved random id | `NitroDebuggerLoader.mm:37-49`, `NitroDebuggerStartup.kt:57-67` | yes, both platforms |
| Android `name` = `device_name`, else the model | `NitroDebuggerStartup.kt:69-71` | yes |
| No `wss://` on Android | `WebSocketConnection.kt:311-315` | yes |

### 2.5 Nothing claims Log, Screenshot or `Hub.broadcast` ships

- `Log`/`Screenshot` appear only as reserved and deferred names (SPEC.md:151, 524, 548, 618), as payload types in C.1 (:611, D-6), and in App. C history (:605, which now carries the deferral note).
- `Hub.broadcast` appears once (SPEC.md:430), saying the spike used it and v1 doesn't define it (D-14).
- Outside SPEC, the names appear only in the spike code, in protocol type tests and in the C++ ABI tests, where the name is an arbitrary event (D-14 records this). No claim that they ship.

## 3. Public repo hygiene

- `git ls-files -z | xargs -0 grep -nIE '/var/folders|/private/tmp|adb\.pubkey=[A-Za-z0-9]|/Users/'`, outside `orchestration/reviews`: three hits, `spikes/ios-build-baseline.log:17635`, `spikes/ios-build-spike-b.log:779` and `spikes/ios-build-spike.log:986`. In all three the match is `/Users/node_modules/.bin`, an entry in the `PATH` of Node's parent-directory walk. It names no account and is not a local path anyone could follow. The other entries on those lines are `~/…` and `<tmp>/…`, which §3 allows. Not a finding.
  - Those same `PATH` lines list which developer tools are installed under `~`. That isn't personal data and §3 allows it; I mention it only so the user knows it's there.
- Inside `orchestration/reviews`:
  - `T1-r1.md:29`, `T2-r1.md:9` and `T11-r1.md:7` quote `/Users/` as a grep pattern.
  - `final-r1.md:16,23` quote `/var/folders/rx/…` (a truncated fragment, no account name) and the grep patterns.
  - This file quotes the patterns too. No account names.
- A case-insensitive grep of tracked files for the account name and for the old adb key prefix finds nothing. The tracked e2e log holds throwaway simulator UDIDs (deleted), hashed device keys and random `processId`/`connectionId` values. It has no `stableId`, IDFV, `ANDROID_ID` or adb serial.
- Names and emails in tracked files:
  - the MIT notice "© 2026 Szymon Chmal" (`packages/link/NOTICE:15`, quoted in ORCHESTRATION.md:12, `orchestration/briefs/T1.md:9` and two reviews);
  - yyjson's author email in its licence and headers;
  - the test hostname `secret@mac.local` in `agent.test.ts`.

  All are licence-required or test fixtures.
- No private keys, tokens, `.env`, `.pem` or `.p12` files are tracked.
- `git log`: 108 commits, all authored and committed by the configured identity. No `Co-Authored-By`, "Generated with", Claude or Anthropic text in any message.

## 4. Definition of done (ORCHESTRATION §11)

| Item | State |
|---|---|
| T0–T11 merged, each with a `PASS` review | **Met**, with T9 deferred by the user. The latest review for each of T1-T8, T10a, T10 and T11 says `Verdict: PASS`. T0 is the orchestrator's setup and has no review by design. `git branch --no-merged main` is empty. T12 (SPEC only) is reviewed here. |
| `scripts/e2e.ts` passes on 2 iOS simulators and 1 Android emulator; output in `orchestration/e2e-<date>.log` | **Met.** `orchestration/e2e-2026-12-07.log` is now tracked (`f9ae8a9`). All 7 assertions are `ok` on Debug-E2E-A, Debug-E2E-B and Pixel_8, then `PASSED`. The `--skip-build` caveat goes in the report. |
| Release gate passes on iOS and Android | **Met.** `e2e-release.ts` passed with every check and control `ok`. |
| Final holistic review passes | **Met** with this review. |
| `SPEC.md` updated: `[design]` → `[impl]` with test names; §13 updated | **Met** (§2 above). |
| Short report to the user | Not part of this review; the orchestrator writes it. It should cover: the history question for the scrubbed spike logs; the C.1 entries, which are visible to tools and modules (ORCHESTRATION §8); T9 deferred; the known limits in SPEC §13; the e2e log caveats (`--skip-build`, run order, the old assertion 5 wording); and the disk state from `df` (146 Gi free now). |

Verdict: PASS. Round 1's findings are fixed, SPEC.md describes v1 with citations that hold, and every host check passes again on `main`.

Summary: v1 meets the definition of done. Only three nits remain: an ORCHESTRATION.md version label, a "CI gate" line in App. C history, and old wording in the saved e2e log.

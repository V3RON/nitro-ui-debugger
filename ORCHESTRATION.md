# Orchestration rules: NitroUI debug stack v1

Rules for building the debug stack described in [`SPEC.md`](SPEC.md) with one orchestrator, Sonnet implementers and Opus reviewers. This file and `SPEC.md` are self-contained: after the conversation is compacted, read these two files and `orchestration/STATUS.md`, then continue. Don't rely on memory of earlier discussion.

## 1. Sources of truth

| What | Where | Notes |
|---|---|---|
| Specification | `SPEC.md` (v0.2) | Wins over everything else. Changes go through §8. |
| Spike code (reference, read-only) | `spikes/SpikeApp/Modules/{SpikeDebug,SpikeThird,SpikeHard}` | Working iOS + Android code for most device-side parts. Copy and harden it; don't import from it. |
| Spike logs | `spikes/spike-hub-all.jsonl`, `spikes/*.log` | Evidence behind the `[S-n]` marks. |
| simlock link (MIT, © Szymon Chmal) | `spikes/link/extracted/src/link` + `ports/` | Copied verbatim from simlock `e2a48daa`. This is the source to extract from. Don't read `~/simlock` (the local checkout is 71 commits behind). |
| Bun link adapters (ack-based `unsentBytes`) | `spikes/link/adapters/bun-ws.ts` | From the link spike. |
| C++ envelope + golden vectors | `spikes/link/q5/` | 335 vectors; `gen-golden.ts` regenerates them. |
| NitroUI source (reference) | `../nitro-ui` (main @ `f8f1961`, read-only) | The build targets **published NitroUI 0.4.0**. Where main and 0.4.0 differ, 0.4.0 wins. |
| React Native source (reference) | `~/.bun/install/cache/react-native@0.85.3@@@1`, `~/.bun/install/cache/@react-native/dev-middleware@0.85.3@@@1` | Read-only. |

All paths are relative to the repo root unless absolute. The orchestrator's local checkout path is in its memory, not here: the repo is public.

## 2. Roles

| Role | Who | Runs as |
|---|---|---|
| Orchestrator | the main session | Owns `STATUS.md`, `main`, merges, scheduling, small fixes, device E2E, the final report. |
| Implementer | `claude-sonnet-5-5`, effort `high` | `delegate_task` with `target: { providerInstanceId: "claudeAgent", model: "claude-sonnet-5-5", options: { effort: "high" } }`, `isolation: "worktree"`. One task per delegate. |
| Reviewer | `claude-opus-5-5`, effort `high` | `delegate_task` with `target: { providerInstanceId: "claudeAgent", model: "claude-opus-5-5", options: { effort: "high" } }`. Read-only: no edits, no commits. Every review or re-check is a **new** `delegate_task`, never a message to an old thread. |

Mechanics:
- Implementers: `role: "implementation"`, `isolation: "worktree"`, `title: "T<n> <slug>"`.
- Reviewers: `role: "review"`, `isolation: "shared"`. They read the task branch with `git diff main...task/T<n>-<slug>` and find its worktree with `git worktree list`.
- **A worktree starts from the parent's current commit, and uncommitted edits are left out.** Commit everything a task needs to `main` before delegating it.
- The implementer's first step is `git switch -c task/T<n>-<slug>` inside its worktree.
- Call `orchestrator_capabilities` once at the start, before the first `delegate_task`; again only after an error.
- Don't poll delegates. Follow the `next` hint each `delegate_task` returns. Cancel delegates you no longer need with `task_cancel`.
- Implementers and reviewers do their own work and start no subagents.
- Don't use the `Workflow` tool unless the user asks for it.

## 3. Workspace and git

**Repository:** the `debug-stack/` directory, pushed to the **public** GitHub repo `v3ron/nitro-ui-debugger` (remote `origin`).

**Public repo rules:** commit no absolute local paths (write `~` or repo-relative paths), no emails other than git authorship, no tokens, no device logs that aren't from throwaway simulators or emulators. Only the orchestrator pushes, and only `main`, after each merge. Task branches stay local.

**T0 setup (orchestrator, when orchestration starts):**
- Run `git init` and add a `.gitignore` covering `node_modules`, `.nitro/build`, `.nitro/android`, `android/app/build`, `*.log`, `.DS_Store`.
- Commit `SPEC.md`, `ORCHESTRATION.md` and `spikes/` (sources and the jsonl logs, without node_modules or build output).

**Target layout:**

```
packages/link/         TS: simlock link + Bun adapters                 (T1)
packages/protocol/     TS: message types, constants, deviceKey          (T2)
packages/debugger/     npm "nitro-ui-debugger"; Apple module and Android lib "NitroDebugger"
  cpp/core/            C++ core + C ABI (nitro_debug.h)                 (T3)
  cpp/link/            C++ device link                                  (T4)
  cpp/apple/           +load, identity, URLSession transport (ObjC++)   (T5)
  android/ + cpp/android/  initializer, identity, transport, JNI        (T6)
  src/                 Nitro spec, JS facade, agent                     (T7)
  plugin/              Rolldown plugin + hub                            (T8)
  cpp/domains/, src/domains/  Log, Screenshot                           (T9)
apps/example/          NitroUI 0.4.0 app (create-nitro-ui@0.4.0) + Modules/ThirdPartySample  (T10)
docs/                  README, THIRD_PARTY.md, PROTOCOL.md               (T11)
orchestration/         STATUS.md, briefs/, reviews/, deviations.md      (orchestrator)
```

**Branches:**
- One branch per task: `task/T<n>-<slug>`, worked on in its own worktree.
- Implementers commit only on their branch, using Conventional Commits (`feat(core): …`, `test(link): …`).
- The user's git identity; no AI author or co-author trailers.
- Implementers never push. Never rewrite or force-push `main`.
- The orchestrator merges into `main` (`--no-ff`) after review passes, then rebases or merges `main` into branches still open if they need it.

**Ownership:** each task owns the paths listed in §5. Editing outside them needs the orchestrator's approval, recorded in the brief. Shared files (root `package.json`, `bun.lock`, `.gitignore`) belong to the orchestrator; a task that needs a change there says so in its final report.

## 4. Machine rules (every role)

**Disk:**
- The disk is nearly full (5–12 GB free during the spikes).
- Run `df -h ~` before any native build and stop if less than **8 GB** is free.
- After device work, delete `apps/example/.nitro/build`, `apps/example/.nitro/android` and `apps/example/android/app/build`.

**Native builds and devices:**
- **One native build or device session on the machine at a time.** Only the orchestrator, or the single task it has scheduled for devices (T5, T6, T9, T10), uses simulators and emulators.
- Simulators: create your own (`xcrun simctl create Debug-<task>-A …`) and delete them when done. Never touch simulators you didn't create.
- Emulators: start AVDs **only with `-read-only`**. Never create, modify or delete the user's AVDs. Kill emulators you started.
- Ports: dev server 8081, hub 9230. One dev server at a time; stop it when done.

**Read-only places:** `~/simlock`, `~/Projects/pitlane`, `../nitro-ui`, the Bun cache, everything outside `debug-stack/` except build caches.

**Never:**
- `npm publish`; `git push` by anyone but the orchestrator (see §3);
- global installs (`npm i -g`, `brew`) or changes to the user's shell or tool config;
- posting anything to external services.

**Versions:** pin NitroUI 0.4.0, `nitro-core 1.0.0-alpha.nightly.137.gd4793c40b8b8` and Bun 1.3.14 behaviour. Don't upgrade dependencies.

## 5. Tasks

`Deps` must be merged into `main` first. "Checks" are commands the implementer runs and pastes, then the reviewer reruns. A task is done when its checks pass and the review is `PASS`.

| Task | Owns | Spec | Deps | Checks |
|---|---|---|---|---|
| **T0** Repo setup (orchestrator) | root files, `orchestration/` | §3 | none | `git log` shows the initial commit. `bun install` at the root and `bunx nitro-ui prepare` in `apps/example` succeed with an empty `packages/debugger` stub. |
| **T1** Link package | `packages/link/` | §5.4, §5.5, App. B | T0 | `bun test packages/link` passes. The simlock suite is copied with its 5 test files. The one known Bun failure (`utf8Length`, lone surrogate) is skipped with a comment naming the cause. The flaky "20 MiB at most 20.2 MiB" test is fixed or skipped, with the reason given. Adapter tests reproduce `spikes/link/q2`, plus `q4` relay integrity and boundedness. `tsc --noEmit` is clean. `NOTICE` carries simlock's MIT licence. |
| **T2** Protocol package | `packages/protocol/` | §4.3, §5.1–5.3, §7.5 | T0 | Types for every message in §5.2, §5.3 and §7.5. Runtime validators for `hello` and envelopes. `deviceKey()` with test vectors: 20-byte sha256 hex prefix. Constants: ports, timeouts, size limits, heartbeat. `bun test packages/protocol` and `tsc` clean. |
| **T3** C++ core + C ABI | `packages/debugger/cpp/core/` | §5.2, §5.3, §6.4, §6.5, §8.1 | T0 | Final `nitro_debug.h` exactly as in §8.1, including the appended fields and the contract as comments. Router, registry, enable tracking, pending calls with 10 s timeout, the JS domain interface, and the `hello` builder. JSON through a vendored small parser (yyjson recommended; keep its licence). Host tests through `scripts/test-cpp.sh`: clang++ `-std=c++20 -Wall -Wextra -Werror`, run normally, then under `-fsanitize=address,undefined` and under `-fsanitize=thread`, all clean. A fake transport covers every row of §8.1's contract. |
| **T4** C++ device link | `packages/debugger/cpp/link/` | §5.4, §5.5 | T1, T3 | Envelope, channels, credit, scheduler and ack-based `unsentBytes`, all matching the TS link. 335/335 golden vectors (`spikes/link/q5`). Scenario transcripts generated from the TS link (open/data/credit/end/stop/reset/limit cases): C++ produces identical frames. A host bridge test streams 20 MB both ways between the C++ link and the TS link (from T1) over a real socket, data intact, JSON latency bounded while bulk streams. TSan clean. |
| **T5** iOS platform | `packages/debugger/cpp/apple/`, `ios/` | §4.2, §5.1, §6.1, §6.2, §9 | T3, T4, T7 | All of it `#if DEBUG`: `+load`, `didFinishLaunching`, `hello` identity (§5.3), the `URLSessionWebSocketTask` transport with `sendPing`-based acknowledgement, 2 s reconnect, saved hub URL. Device check on **one** simulator it creates: connect, `hello`, 2 reloads on one `connectionId`, connect before JS on a cold start. Paste the hub log. A Release build of the example app passes the `nm` gate (§9). |
| **T6** Android platform | `packages/debugger/android/`, `cpp/android/` | §4.2, §5.1, §6.1, §6.2, §8.4, §9 | T3, T4, T7 | `activityInitializer` (no-op unless debuggable), identity, a hardened Kotlin WebSocket (fragments, ping/pong acknowledgement, close codes), JNI glue, and `android/nitro-ui.cmake` with `--undefined` for the JNI entry point and `nitro_debug_api_v1`. Paste `llvm-nm -D` showing both exported. Device check on one `-read-only` emulator: as in T5, plus the plugin's `adb reverse`. |
| **T7** JS facade + agent | `packages/debugger/src/` (not `src/domains`), `nitro.json`, `package.json` | §3, §6.3, §6.4 | T3 | `DebugSession` C++ HybridObject (spec as in §6.3 and §6.4, plus `emit`). Its destructor sends `Target.destroyed`. Synchronous JS handlers. `sendBlob` copies. The agent per §6.3. `peerDependencies` per §3. Nitrogen generates bindings without errors. `tsc` clean. Unit test the destructor path with the T3 host harness. |
| **T8** Plugin + hub | `packages/debugger/plugin/` | §4.3, §5, §7 | T1, T2 | Dev-server detection by `argv[1]` (§7.1). Entry injection through `options` + `transform` (§7.2). Production no-op. Options (§7.6). Hub: registry, duplicate-key rule (§4.3), id remapping, enable aggregation, tool protocol, timeouts, heartbeat, channel relay through `packages/link`, `adb reverse` following `adb track-devices`, Bonjour advertisement. Bun integration tests with fake devices and tools: two tools sending the same ids to one device; JS timeout; device disconnect failing pending requests; relayed channel; duplicate keys without flapping. `bun test` clean. |
| **T9** Built-in domains | `packages/debugger/cpp/domains/`, `src/domains/` | §5.3, §12 | T5, T6, T7, T8 | `Log`: the agent forwards `console.*` as `Log.entry` events through JS `emit`, only while enabled. `Screenshot.capture`: the key window as PNG over a channel; iOS `UIGraphicsImageRenderer`, Android `PixelCopy`. Device check on one simulator and one emulator: a PNG with valid dimensions reaches a test tool through the hub. |
| **T10** Example + third-party sample + E2E | `apps/example/`, `scripts/e2e*` | App. A, §8.2, §9, §13 | T9 | `Modules/ThirdPartySample` binds **optionally** with `dlsym` and the vendored header (no dependency on the debugger) and serves `Sample.ping`. `scripts/e2e.ts` drives the hub as a tool and asserts: 2 simulators with different keys; reloads keep `connectionId`; JS domain; third-party domain; screenshot channel; Android emulator; Release gate; an app built **without** the debugger running the sample module without crashing. |
| **T11** Docs | `docs/` | whole spec | T8 (draft), T10 (final) | `README.md` (installing and using it), `THIRD_PARTY.md` (§8, including the Android `--undefined` requirement and the C ABI contract), `PROTOCOL.md` (for tool authors: §5, §7.5). Every example compiles or runs. |

### Waves

| Wave | Tasks | Parallel |
|---|---|---|
| 1 | T0, then T1 ‖ T2 ‖ T3 | up to 3 implementers |
| 2 | T4 ‖ T7 ‖ T8 | up to 3 (no devices) |
| 3 | T5 → T6 | one at a time (devices, disk) |
| 4 | T9 | devices |
| 5 | T10, with T11 alongside | devices for T10 only |
| 6 | Final holistic review (§7) and report | |

No more than **3 implementers at once**, and only one of them on devices.

## 6. Implementer brief (template)

The orchestrator writes each brief to `orchestration/briefs/T<n>.md` and passes it as the task. A brief is the implementer's only context, so it must stand alone.

```
# T<n>: <title>
Repo: your worktree of nitro-ui-debugger (public: no absolute local paths or personal data in commits)   Branch: task/T<n>-<slug>
Goal: <one paragraph>
Read first: SPEC.md §<list> (the source of truth); ORCHESTRATION.md §4 (machine rules); <reference files from §1>
You own: <paths>. Don't edit anything else; if you must, stop and say why in your report.
Acceptance checks (run them all; paste the exact commands and their output): <from §5>
Known pitfalls: <the relevant items from §10>
Out of scope: <list>
When the spec seems wrong or silent: don't change SPEC.md. Choose the most conservative option, mark it in the code with `// SPEC-GAP:`, and list it under "Spec gaps" in your report.
Finish with: a commit on your branch, then a report with Summary, Files, Checks (commands + output), Spec gaps, Deviations, Open risks.
```

## 7. Reviewer brief (template) and verdicts

The reviewer gets **the brief, the spec sections and the diff** (`git diff main...task/T<n>-<slug>`, plus the worktree path). It does **not** get the implementer's summary, so its read isn't anchored on that. It gets the list of checks to rerun, not their claimed output.

The reviewer's job:
1. Rerun every acceptance check itself. Device checks run only if the orchestrator says devices are free; otherwise read the pasted logs and judge whether they prove the claim.
2. Check conformance with each referenced spec section. Name the section for every finding.
3. Hunt for correctness problems: threads (§6.5), lifetimes (§8.1 contract), ABI stability, reconnects and reloads, Release safety (§9), resource leaks, error paths, tests that pass without testing anything.
4. Check `SPEC-GAP` decisions and say whether they're acceptable.

Write the output to `orchestration/reviews/T<n>-r<round>.md`:

```
Verdict: PASS | CHANGES_REQUIRED
Checks rerun: <command → pass/fail>
Findings (most severe first):
- [blocker|major|minor|nit] <file:line> — <defect> — <failure scenario> — <spec §>
Spec gaps: <accept | reject + why>
```

`blocker` and `major` findings mean `CHANGES_REQUIRED`. Minor findings and nits alone may still `PASS`.

## 8. Loop and escalation

1. Implementer finishes; the orchestrator checks that the report has every section and that the checks were actually run. If not, it goes back with no review.
2. A reviewer starts (a new `delegate_task`).
3. On `CHANGES_REQUIRED`:
   - **Blockers and majors** go to a new implementer `delegate_task` with the brief, the review file and the same branch.
   - **Minors and nits** (each under ~20 changed lines): the orchestrator fixes them itself in the branch. No delegate.
   - Then a new reviewer round, which checks the findings plus anything the fix touched.
4. **At most 2 fix rounds per task.** After that, or on any disagreement about the spec, stop the task and ask the user with a short summary: what failed, the options, a recommendation.
5. On `PASS`: merge into `main`, update `STATUS.md`, unblock dependent tasks.

**Spec changes:**
- Only the orchestrator edits `SPEC.md`.
- A spec gap or deviation that changes behaviour visible to tools, third-party modules or the wire protocol needs the **user's** OK.
- Clarifications that don't change behaviour: the orchestrator decides and records them in `orchestration/deviations.md` and in a new Appendix C entry.
- **Frozen once T3 merges:** the C ABI (`nitro_debug.h`), the wire format (§5.1–5.4) and `Device.hello` `protocol: 1`. After that, only additive changes.

## 9. Status tracking

The orchestrator keeps `orchestration/STATUS.md` up to date after every event: delegate started, report in, review verdict, merge, escalation. It holds a table of tasks (state, branch, delegate thread link, review round, last note), the current wave, free disk, which devices are in use, and open questions for the user. After a context compaction, read it first.

## 10. Known pitfalls (paste the relevant ones into briefs)

1. **Android drops unreferenced code.** Each module is a static library linked into `libNitroUIRuntime.so`, and object files nothing references are dropped. That includes JNI functions and code reached only through `dlsym`. The result is an `UnsatisfiedLinkError` at startup. Fix: `target_link_options(NitroUIRuntime PRIVATE "LINKER:--undefined=<symbol>")` in the module's `android/nitro-ui.cmake`. [S-2]
2. **SwiftPM caches the module manifest.** If `cpp/` is added after a first build, edit `Package.swift`'s text and run `bunx nitro-ui prepare`. [S-1]
3. **Debug native builds run the plugin too.** Xcode and Gradle Debug builds run it in `development` mode in short-lived `cli.ts bundle` processes, and `watchMode` is always `false`. Only `dev.ts` may start the hub. [S-12]
4. **Inject into the exact entry only.** Matching by file name also hit six packages' `src/index.ts`. [S-12]
5. **The session destructor runs on any thread.** Never call into JS from it. [S-5]
6. **Bun's client `WebSocket.bufferedAmount` is always 0.** Use acknowledgement-based `unsentBytes` everywhere. [S-15]
7. **Bonjour isn't reachable from emulators.** Android needs `adb reverse` of the hub port; the CLI only reverses 8081. [S-13]
8. **`ro.serialno` can't be read from an Android app,** and `ro.kernel.qemu.avd_name` is empty on API 36. Use `ro.boot.qemu.avd_name`. [S-8]
9. **Don't name modules `NitroUI…` or `NitroModules…`.** The CLI rejects those names. [src]
10. **`nitro-ui bundle` needs `--asset-catalog <dir>`** when the app imports images (iOS).
11. **A JS callback must not leak into a dead runtime.** Drop JS domains in the session destructor before anything else can call them. [S-5, S-6]
12. **simlock link limits:** 64 open channels per side per link; a 30 s accept timeout; a 60 s stall timeout; no flow control on text. Devices open channels only in reply to a tool's request. [S-15]

## 11. Definition of done (v1)

- T0–T11 merged into `main`, each with a `PASS` review.
- `scripts/e2e.ts` passes on 2 iOS simulators and 1 Android emulator, and the output is saved in `orchestration/e2e-<date>.log`.
- The Release gate passes on iOS and Android.
- The final holistic review passes: one Opus reviewer reads the whole `main` against `SPEC.md` and the §13 list.
- `SPEC.md` is updated: `[design]` marks proven by the build become `[impl]` with test names; §13 is updated.
- A short report to the user: what shipped, what's still unverified, how to run it, deviations and their approvals, and the disk state after cleanup.

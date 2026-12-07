# T7 fix round 1: JS facade + agent
Branch: `task/T7-fix1`, made from the round 1 work: `git switch -c task/T7-fix1 task/T7-js` in your worktree, then `git merge main`. `main` now has T8 (`packages/debugger/plugin`, `exports["./plugin"]` and its dependencies in `packages/debugger/package.json`). Keep both sets of exports and dependencies. For `bun.lock`, take `main`'s version and rerun `bun install`. Read `orchestration/briefs/_common.md` and `orchestration/briefs/T7.md` first: same rules, ownership and acceptance checks. The core (`cpp/core/`), `nitro_debug.h` and the wire are frozen.

**Why:** review `orchestration/reviews/T7-r1.md` returned CHANGES_REQUIRED. Read it in full.

**Must fix:**
1. **Bind blobs to their request (major).** `BlobSink::open` must receive the request the reply answers (the core's `Request`, which `JsSession` already has where it calls `open`), so the channel opens on the connection that request came from. T4, in progress, provides `Core::sendBlob(const Request&, bytes)` with that contract; shape `BlobSink` so the orchestrator's wiring is one line over it. Test: a reconnect while a JS handler runs → no channel is opened on the new connection for the old request's reply (fake sink records the request it was given).
2. **Minors:**
   - Never leave channels open for a reply that names none. If opening fails partway through several blobs, abort the ones already opened and answer an error. If the runtime ends after the handler returns but before the reply goes out, abort them too. Give the sink an abort path if it needs one, and test both cases.
   - Don't expose `dispose()` on what `getDebugSession()` returns. Only the runtime's end may tell tools the runtime ended.

**Nits, if cheap:** document in `state()` that it blocks the calling (JS/main) thread for up to 1 s; make `emit` with invalid JSON or a bad name throw a clear error in Debug (it is a programming error), or document why it drops. Registering the same domain twice in one runtime still throws (§5.3), so document it for hot reload in the facade's comment.

**Leave alone:** the old placeholder `NitroDebugger.nitro.ts` and its Swift/Kotlin classes. T5 removes them together with a native build.

**Acceptance:** everything in `T7.md`, rerun: `cd apps/example && bunx nitro-ui prepare --clean`; `bunx tsc --noEmit -p .` (5.9.3) and `bun test ./src` in `packages/debugger`; `packages/debugger/scripts/test-cpp.sh` twice; and `bun test packages/debugger/plugin` still passes after the merge.

**Finish with:** commits on `task/T7-fix1`, then a report with Summary, Files, Checks (commands + output), a table mapping each review finding to its fix and test, Spec gaps, Deviations, Open risks.

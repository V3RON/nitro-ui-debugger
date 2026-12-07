# T12: SPEC update after the final review (`SPEC.md`)
Branch: `task/T12-spec`. Read `orchestration/briefs/_common.md` first; the rule "don't edit `SPEC.md`" does not apply to this task: `SPEC.md` is the task.

**Goal:** make `SPEC.md` describe what v1 shipped, as ORCHESTRATION §11 requires, using the final review's lists. Plus three small follow-ups from that review.

**Read first:**
- `orchestration/reviews/final-r1.md`: all of it, and especially section 4 ("SPEC.md updates") and the minor findings about stale text and Appendix C.1.
- `orchestration/deviations.md` (D-1 to D-14) and `orchestration/STATUS.md` (decisions).
- `SPEC.md`, all of it.

**You own:** `SPEC.md`; `packages/link/README.md`; comments and log wording only in `scripts/e2e-release.ts` and `scripts/e2e.ts` (no behaviour change).

**What to do:**
1. **Marks (final-r1 §4.1, §4.2):** add the `[impl]` mark to the marks table, and change each `[design]` listed in §4.2 to `[impl]`, citing the test or e2e assertion the review names (test names or `scripts/e2e.ts` assertion numbers; keep citations short, in the style SPEC already uses for spikes, for example `[impl: routing.test.ts "…"]` or `[impl: e2e 5]`). Verify each cited test name exists (grep) before citing it. Leave a mark as `[design]` if you can't find its proof, and list it in your report.
2. **Stale text (final-r1 §4.3 and the minor finding):** fix each item: the version line (call it v1); `link/` and `protocol/` as private workspace packages (D-1 closed by D-14); `Log`/`Screenshot` reserved and deferred, not shipped (T9 deferred); adb device tracking as implemented; tool sockets and routing as implemented; the header link to `packages/debugger/cpp/NitroDebugger/nitro_debug.h` instead of the spike; the no-debugger case as tested (e2e-without-debugger); "CI gate" → a Release gate script run by hand (`scripts/e2e-release.ts`), with no CI in v1.
3. **§13 (final-r1 §4.4):** replace §13 with the review's proposed text. Keep the "Accepted limitation" paragraph. Add the known limits recorded in STATUS/D-14 if the proposed text misses them (emulator latency through `adb reverse`, no per-attempt connect timeout on iOS, no read timeout on either platform, Android `ws://` only).
4. **Appendix C.1:** add each behaviour from the review's minor finding "accepted behaviours missing from SPEC Appendix C.1" (about 15 items) as a short clarification entry, with the source file:line the review gives (check that each still holds in the code; if one doesn't, say so in your report instead of adding it).
5. **Follow-ups:**
   - `packages/link/README.md`: where it tells readers to run `bunx tsc`, say to use the package-local TypeScript 5.9.3 (the root `bunx tsc` resolves to 7.0.2), matching how the other docs say it.
   - `scripts/e2e-release.ts`: a one-line comment that on iOS the yyjson pattern is best-effort (the iOS Debug binary lists no yyjson symbol, so it has no positive control there; the core, C ABI and socket patterns do).
   - `scripts/e2e.ts`: the assertion 5 message must not claim more than it tests: it sends requests with the same ids from 2 tools to two devices; the id rewriting proof is the host test `routing.test.ts`. Reword the printed line accordingly (wording only).

**Rules:**
- Change no wire message, field, error code, ABI declaration or behaviour. If a fix seems to need one, stop and report it.
- Keep SPEC's style: short sentences, tables where it already uses them.
- No absolute local paths, no personal data.

**Acceptance checks** (no devices, no native builds):
1. `grep -n "\[design\]" SPEC.md`: paste the remaining ones, each with the reason it stays.
2. Every cited test name or file exists (paste the grep you used).
3. `bash docs/examples/run.sh` still passes (docs link into SPEC).
4. `tsc --noEmit -p scripts/e2e.tsconfig.json` with TypeScript 5.9.3 (`packages/debugger/node_modules/.bin/tsc`).
5. `git diff --stat main` shows only the files you own.

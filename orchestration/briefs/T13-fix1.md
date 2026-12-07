# T13 fix round 1: one ping in flight, and room in the freeze window
Branch: `task/T13-fix1`. In your worktree, run `git switch -c task/T13-fix1 task/T13-heartbeat`, then `git merge main` (no conflicts expected).

Read `orchestration/briefs/_common.md` and `orchestration/briefs/T13.md` first: the same rules, ownership and acceptance checks apply, except that `SPEC.md` is no longer in the repository (leave SPEC alone; keep code comments that cite `§5.1` / `§5.4` as they are). No wire, ABI or close-code change.

**Why:** review `orchestration/reviews/T13-r1.md` passed with minor findings. Read it in full. Fix minors 1 and 2. Minor 3 and the nits are the orchestrator's (docs).

**Must fix:**
1. **One ping in flight (minor 1, `DeviceLink.cpp` `beatLocked`).** The heartbeat must not send a ping while any ping on that socket is unanswered (`connection.unanswered` set). The 6 s close still counts from the first unanswered ping, so detection timing doesn't change.
   - `armLocked` must not arm the heartbeat deadline while a ping is unanswered (else the timer fires in a loop); it still arms the silence limit.
   - Update the comments that describe a second ping in flight (`Scheduler.hpp` header, `DeviceLink.hpp`, any others) and the tests that relied on it (`link_heartbeat_test.cpp`: at least `a_socket_that_stops_answering_is_closed_after_six_seconds`, `a_heartbeat_ping_never_acknowledges_what_was_sent_after_it`, `pongs_without_a_payload_answer_pings_in_the_order_they_went_out`). Add a test that no second ping goes out while one is unanswered and that the socket still closes at 6 s, not before.
   - Keep the iOS in-order pong matching if Android's re-asked probe or anything else can still leave two pings out; otherwise simplify it, and say which in your report.
   - Drop the deviation "a heartbeat may send a ping while an acknowledgement ping is unanswered" from your report.
2. **Room in the e2e freeze window (minor 2, `scripts/e2e.ts` section 8).** The state requests right before the freeze restart each device's ping cycle, so iOS always lands at the 8 s worst case with 0.5 s margin. Wait about 1 s after the last request before freezing (or otherwise decouple the freeze from those pings), keep the window at 5.5–8.5 s, and fix the `inTime` comment to say what it measures.

**Acceptance:**
- `bash packages/debugger/scripts/test-cpp.sh` (plain, ASan+UBSan, TSan, leaks); transcripts unchanged.
- `bun test packages`; `tsc` 5.9.3 on `scripts/e2e.tsconfig.json`.
- Devices (you hold the device session; `df -h ~` ≥ 8 GB before each native build): `bun scripts/e2e.ts` passes in full (2 simulators + 1 emulator), section 8 included; paste each device's close time after the freeze. `bun scripts/e2e-release.ts` passes.
- Clean-up as in T13.md check 6.

**Finish with:** commits on `task/T13-fix1`, then a report with: Summary, Files, Checks (commands + output), a table mapping each finding to its fix and test, Deviations, Open risks.

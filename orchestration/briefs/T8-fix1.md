# T8 fix round 1: plugin + hub
Branch: `task/T8-fix1`, made from the round 1 work: `git switch -c task/T8-fix1 task/T8-plugin` in your worktree, then `git merge main` (T3 core, D-8–D-11, the updated `DeviceInfo` in `packages/protocol`). For `bun.lock` conflicts take `main`'s version and rerun `bun install`. Read `orchestration/briefs/_common.md` and `orchestration/briefs/T8.md` first: same rules, ownership and acceptance checks.

**Why:** review `orchestration/reviews/T8-r1.md` returned CHANGES_REQUIRED. Read it in full. New decisions on `main`: D-10 (announcement ordering the hub must tolerate) and D-11 (device labels, envelope-only rewriting, `/device` Origin check, Bonjour type).

**Must fix:**
1. **Never re-serialize payloads (major, §7.4, D-11).** Forward each message's original text. Rewrite only the envelope fields (`id`, `device`, `target`, `channels`) with a text-level edit of the top-level object that keeps every other byte as it was: payload numbers, key order and formatting. Parsing for routing is fine; serializing the parsed payload is not. Test on real sockets with a payload like `{"ns":1733561234567890123,"big":1e400,"f":1.0,"neg":-0,"map":{"b":1,"10":2}}` in a request, a response and an event: it reaches the other side byte for byte inside the payload.
2. **Device labels (major, D-11).** Fill `model`, `osVersion`, and when present `simulatorUdid` and `avdName` in `Hub.listDevices` and `Hub.deviceAdded`, matching `DeviceInfo` on `main`. Test it.
3. **Minors from the review:** abort only the channels opened for the dropped message (not every channel to that peer); a reconnect of the same `processId` must not keep a `#2` key for good, and its subscriptions follow it back to the base key; prune `#processKeys` / `#replacedAt`; `/device` refuses a present non-localhost `Origin` (test it). Add the review's nits if they're cheap: the 1009 comment, the §7.3 comment, and a test for the 65th channel waiting.
4. **D-10:** confirm a test covers a newer runtime's `Target.created` / `Device.domainAdded` arriving before the older runtime's `Target.destroyed` (the domain must stay listed under its new owner). Add it if not.

**Acceptance:** everything in `T8.md`, rerun: `bun test packages/debugger/plugin` (several runs), the 5.9.3 type check, and `bun test packages/protocol packages/link`.

**Finish with:** commits on `task/T8-fix1`, then a report with Summary, Files, Checks (commands + output), a table mapping each review finding to its fix and test, Spec gaps, Deviations, Open risks.

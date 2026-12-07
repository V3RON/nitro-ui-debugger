# T4 fix round 1: C++ device link
Branch: `task/T4-fix1`, made from the round 1 work. In your worktree, run `git switch -c task/T4-fix1 task/T4-link-cpp`, then `git merge main`. `main` now has:
- T7, in `cpp/session/`;
- T7's additions to `scripts/test-cpp.sh`. The only conflict is in that script: three small hunks. Keep both sides, with every pass running both T4's and T7's tests.
- T8, in `plugin/`.

For `bun.lock`, take `main`'s version and rerun `bun install`.

Read `orchestration/briefs/_common.md` and `orchestration/briefs/T4.md` first: the same rules, ownership and acceptance checks apply. `nitro_debug.h`, the wire JSON and `protocol: 1` are frozen, so only additive core changes are allowed.

**Why:** review `orchestration/reviews/T4-r1.md` returned CHANGES_REQUIRED. Read it in full, and also `orchestration/reviews/T7-r2.md` (its nits).

**Allowed outside your round 1 paths:** `packages/debugger/cpp/session/` and `packages/debugger/test/cpp/session/`, only for the items below.

**Must fix:**
1. **Blobs must not use up channel slots (major, §5.5).** Call `stop()` after `end()` in `Core::sendBlob`. Make the same change in T7's `ChannelBlobSink` (`cpp/session/BlobSink.hpp`), so a blob channel frees its slot without waiting for the reader. Remove the two `writable.close()` calls in the bridge test that hid this. Add a test against the TS link: 70 or more blobs on one connection all arrive.
2. **Wire T7 to T4.** Do the `WIRING(T4)` step in `cpp/session/BlobSinkWiring.cpp` as its comment says, so JS `sendBlob` works.
3. **T7-r2 nits** while you are there:
   - guard an empty `abort` in `~ReplyChannels`;
   - make the session reconnect test use `Request::connection` instead of `params`;
   - check the reply size before opening channels, so an oversized reply opens none.
4. **A platform that forgets pings must fail loudly (minor).** The default `Transport::sendPing` must log an error once per connection the first time the link needs an acknowledgement, saying that bulk data will stop. Test it.
5. **Nit:** callbacks must not pile up after the core shuts down. Drop or refuse them, and test it.

**Acceptance:**
- Everything in `T4.md`, rerun on the merged tree: `bash packages/debugger/scripts/test-cpp.sh` twice, with T4's and T7's tests in every pass.
- `bun test packages/debugger/test` several times, `bun test packages/link`, and `bun test packages/debugger/plugin`.
- `cd packages/debugger && bun test ./src`.
- `cd apps/example && bunx nitro-ui prepare`.

**Finish with:** commits on `task/T4-fix1`, then a report with these sections:
- Summary
- Files
- Checks (commands + output)
- a table mapping each review finding to its fix and test
- Spec gaps
- Deviations
- Open risks

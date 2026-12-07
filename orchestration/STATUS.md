# Status

Last update: 2026-12-07. **Orchestration running.** Repo: https://github.com/V3RON/nitro-ui-debugger (public; the orchestrator pushes `main` after each merge).

## Next step

Wave 1: delegate T1 ‖ T2 ‖ T3 (briefs ready in `briefs/`). Delegation from the original thread failed: its folder (the scratch root) isn't a git repo, so `delegate_task` worktrees can't be made. The repo is registered as T3 project `nitro-ui-debugger`; the orchestrator must run in a thread of that project. Then: `orchestrator_capabilities`, three `delegate_task` calls per ORCHESTRATION §2, record thread links here.

## Tasks

| Task | State | Branch | Delegate | Review round | Note |
|---|---|---|---|---|---|
| T0 | done | main | orchestrator | n/a | bun install + nitro-ui prepare OK; deviations D-1…D-5 |
| T1 | delegating | task/T1-link | | 0 | brief: briefs/T1.md |
| T2 | delegating | task/T2-protocol | | 0 | brief: briefs/T2.md |
| T3 | delegating | task/T3-core | | 0 | brief: briefs/T3.md |
| T4 | blocked (T1, T3) | | | | |
| T5 | blocked (T3, T4, T7) | | | | |
| T6 | blocked (T3, T4, T7) | | | | |
| T7 | blocked (T3) | | | | |
| T8 | blocked (T1, T2) | | | | |
| T9 | blocked (T5–T8) | | | | |
| T10 | blocked (T9) | | | | |
| T11 | blocked (T8 / T10) | | | | |

## Machine

- Free disk at last check: about 13 GB (minimum for native builds: 8 GB).
- Devices in use: none. Spike simulators deleted; emulators stopped.
- Dev server: not running.

## Decisions on record

- **No Hermes debugger / CDP.** Too slow.
- **Ships as a separate package.** Can move into core later (SPEC §10).
- **Device identity matches React Native** (SPEC §4). Parallel copies of one AVD sharing a key is an accepted limitation; the hub keeps both as `#2` rather than flapping.
- **Device receiving is native-first;** JS gets a subset (SPEC §6.4).
- **Third-party modules bind optionally** through `dlsym` and the C ABI (SPEC §8).
- **Models:** implementer Sonnet 5.5 at effort high; reviewer Opus 5.5 at effort high.

## Open questions for the user

None.

# Status

Last update: 2026-12-07. **Orchestration has not started.** The user said they'll compact the conversation and then start.

## Next step

Read `ORCHESTRATION.md`, then do T0 (§3, §5): set up the repo, commit, and get the example app to prepare. Then start wave 1 (T1 ‖ T2 ‖ T3).

## Tasks

| Task | State | Branch | Delegate | Review round | Note |
|---|---|---|---|---|---|
| T0 | todo | main | orchestrator | n/a | |
| T1 | blocked (T0) | | | | |
| T2 | blocked (T0) | | | | |
| T3 | blocked (T0) | | | | |
| T4 | blocked (T1, T3) | | | | |
| T5 | blocked (T3, T4, T7) | | | | |
| T6 | blocked (T3, T4, T7) | | | | |
| T7 | blocked (T3) | | | | |
| T8 | blocked (T1, T2) | | | | |
| T9 | blocked (T5–T8) | | | | |
| T10 | blocked (T9) | | | | |
| T11 | blocked (T8 / T10) | | | | |

## Machine

- Free disk at last check: about 12 GB (minimum for native builds: 8 GB).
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

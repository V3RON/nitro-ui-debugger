# Status

Last update: 2026-12-07. **Orchestration running.** Repo: https://github.com/V3RON/nitro-ui-debugger (public; the orchestrator pushes `main` after each merge).

## Next step

Wave 1 running: T1, T2 merged. T3 CHANGES_REQUIRED; fix round 1 and T8 (brief drafted, briefs/T8.md) wait on Q1. Delegated (Sonnet 5.5, effort high, worktrees) from a thread in the repo's own T3 project. On each report: check the report sections (§8.1), then start a fresh Opus reviewer per §7.

## Tasks

| Task | State | Branch | Delegate | Review round | Note |
|---|---|---|---|---|---|
| T0 | done | main | orchestrator | n/a | bun install + nitro-ui prepare OK; deviations D-1…D-5 |
| T1 | done | main | `wave1-T1-r0`; reviewer `rev-T1-r1` | 1 | PASS (reviews/T1-r1.md); orchestrator fixed 2 minors (bd90e8a: ping re-ask, onPong/heartbeat); D-7; merged |
| T2 | done | main | `wave1-T2-r0`; reviewer `rev-T2-r1` | 1 | PASS (reviews/T2-r1.md); orchestrator fixed 3 minors + 2 nits (5563dc8); merged |
| T3 | changes required | task/T3-core | `wave1-T3-r0`; reviewer `rev-T3-r1` | 1 | CHANGES_REQUIRED (reviews/T3-r1.md): enable before register; native unregister unannounced (needs Q1). Fix round 1 waits for the user's Q1 answer |
| T4 | blocked (T1, T3) | | | | |
| T5 | blocked (T3, T4, T7) | | | | |
| T6 | blocked (T3, T4, T7) | | | | |
| T7 | blocked (T3) | | | | |
| T8 | blocked (T1, T2) | | | | |
| T9 | blocked (T5–T8) | | | | |
| T10 | blocked (T9) | | | | |
| T11 | blocked (T8 / T10) | | | | |

## Machine

- Free disk at last check: about 13 GB on 2026-12-07 (minimum for native builds: 8 GB).
- Devices in use: none. Spike simulators deleted; emulators stopped.
- Dev server: not running.

## Decisions on record

- **No Hermes debugger / CDP.** Too slow.
- **Ships as a separate package.** Can move into core later (SPEC §10).
- **Device identity matches React Native** (SPEC §4). Parallel copies of one AVD sharing a key is an accepted limitation; the hub keeps both as `#2` rather than flapping.
- **Device receiving is native-first;** JS gets a subset (SPEC §6.4).
- **Third-party modules bind optionally** through `dlsym` and the C ABI (SPEC §8).
- **Domains in v1 (user, 2026-12-07):** define only the foundation domains: `Device`, `Target`, `Hub`, plus `Log` and `Screenshot` for T9's end-to-end proof. Nothing else (no `Network`, `ViewTree` or extra built-ins); those names stay reserved only. T2's `Log.entry` / `Screenshot.capture` shapes accepted.
- **Models:** implementer Sonnet 5.5 at effort high; reviewer Opus 5.5 at effort high.

## Open questions for the user

1. **Domain announcements (blocks T3 fix round 1 and T8; must settle before T3 merges).** T3 re-sends `Target.created` with the list; T3-r1 rejects that and also found native `unregister_domain` has no wire message. The hub needs a domain's owner for the 5 s JS timeout (§7.5) and `Hub.listDevices` targets. Recommendation: `Device.domainAdded { name, version, target?: "js", generation? }` for every domain (owner fields only for JS; a new owner for a known name is a move), new `Device.domainRemoved { name }` (native unregister; each JS domain dropped on reload), `Target.created`/`destroyed { target, generation }` without `domains`. Alternative: device enforces the JS 5 s timeout and the wire never carries the owner.
2. ~~Log/Screenshot shapes~~: resolved, see Decisions.
3. **`Hub.*` payloads T2 chose (D-6, needed before T8):** `Hub.time` → `{ now }`, `Hub.deviceRemoved` → `{ deviceKey }`, `Hub.listDevices` targets → `{ target, generation, domains }[]`. Recommendation: accept.

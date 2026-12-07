# Status

Last update: 2026-12-07. **Orchestration running.** Repo: https://github.com/V3RON/nitro-ui-debugger (public; the orchestrator pushes `main` after each merge).

## Next step

Wave 1 running: T1, T2 merged; T3 in review. T3 must not merge before Q1 is settled (wire freeze). Delegated (Sonnet 5.5, effort high, worktrees) from a thread in the repo's own T3 project. On each report: check the report sections (§8.1), then start a fresh Opus reviewer per §7.

## Tasks

| Task | State | Branch | Delegate | Review round | Note |
|---|---|---|---|---|---|
| T0 | done | main | orchestrator | n/a | bun install + nitro-ui prepare OK; deviations D-1…D-5 |
| T1 | done | main | `wave1-T1-r0`; reviewer `rev-T1-r1` | 1 | PASS (reviews/T1-r1.md); orchestrator fixed 2 minors (bd90e8a: ping re-ask, onPong/heartbeat); D-7; merged |
| T2 | done | main | `wave1-T2-r0`; reviewer `rev-T2-r1` | 1 | PASS (reviews/T2-r1.md); orchestrator fixed 3 minors + 2 nits (5563dc8); merged |
| T3 | in review | task/T3-core | `wave1-T3-r0`; reviewer `rev-T3-r1` | 1 | report in (b12e906); 54 host tests clean plain/ASan+UBSan/TSan; wire gaps pending user (Q1) |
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

1. **JS domains on the wire (must settle before T3 merges, when the wire format freezes).** §5.3 says `Target.created` lists the JS domains, but JS registers them after the session exists. T3 implemented re-sending `Target.created` with the updated list. Orchestrator's recommendation: one source-agnostic scheme — `Device.domainAdded { name, version }` for every domain (native or JS), a new `Device.domainRemoved { name }` (native `unregister_domain`, and JS domains dropped on reload), and no `domains` on `Target.created`. Awaiting the user's OK. Related T3 choice: enables are cleared when the socket drops; the hub re-sends `enable` on reconnect.
2. ~~Log/Screenshot shapes~~: resolved, see Decisions.
3. **`Hub.*` payloads T2 chose (D-6, needed before T8):** `Hub.time` → `{ now }`, `Hub.deviceRemoved` → `{ deviceKey }`, `Hub.listDevices` targets → `{ target, generation, domains }[]`. Recommendation: accept.

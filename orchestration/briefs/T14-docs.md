# T14: Concise docs and README
Branch: `task/T14-docs`. Read `orchestration/briefs/_common.md` first. `SPEC.md` is no longer in the repository (user decision); the docs must stand on their own.

**User decisions (2026-12-07):**
- The project is "the universal debugger backend for NitroUI libraries". Library authors are the main audience, then tool authors, then app authors.
- Physical devices are treated as working. Remove every "untested on physical devices" note.
- No reference to `SPEC.md` or to spec sections (`§5.1` and so on) anywhere in the docs.
- Every doc must be short and to the point. Cut what a reader doesn't need to do the task; keep what they do need.
- Credit: "Made by @V3RON", linking to `https://github.com/V3RON`. No company names. **No licence claim, badge or `LICENSE` file**: the licence isn't decided yet.

**You own:** `README.md`, a new `CONTRIBUTING.md`, `docs/` (including `docs/examples/` and its checks), `packages/link/README.md`, `packages/debugger/test/device/README.md`. Nothing else.

**1. `README.md`:** use this text, adjusted only where it would be wrong against the code:

```markdown
# nitro-ui-debugger

### The universal debugger backend for NitroUI libraries

NitroUI libraries shouldn't each ship their own debug server. nitro-ui-debugger gives
every running app one native connection to a hub inside `nitro-ui start`. Libraries plug
into it to expose what they know (requests, storage, state, timings) and any tool
(a DevTools panel, a CLI, an AI agent) reads it through the same hub. Debug builds only.

## Features

- **One backend for every library:** register a domain, answer requests, emit events. No sockets, ports or servers in your library.
- **From JavaScript or native code:** a small JS API, or an optional C interface for native modules that keeps working when the debugger isn't installed.
- **Always connected:** the connection opens natively before JavaScript starts, survives reloads and reconnects on its own.
- **Many devices, no confusion:** each device gets its own id, so tools always know which app they're talking to.
- **Binary data built in:** send screenshots, dumps or files over channels with flow control, next to JSON.
- **Any tool can connect:** a plain WebSocket protocol with typed messages.
- **Nothing in production:** native code compiles out and Release bundles carry no debugger code.

## Compatibility

| nitro-ui-debugger | NitroUI | nitro-core |
|---|---|---|
| unreleased | 0.4.0 | 1.0.0-alpha.nightly.137 |

Nothing is on npm yet; use it from this repository.

## Documentation

- [Add the debugger to your app](docs/README.md)
- [Make your library debuggable](docs/THIRD_PARTY.md)
- [Build a tool](docs/PROTOCOL.md)

## Made by @V3RON

An open source project by [@V3RON](https://github.com/V3RON). If it helps you, a star helps it. 🌟
```

Add a "Contributing" link to `CONTRIBUTING.md` if it fits naturally (one line).

**2. `CONTRIBUTING.md` (new, short):** the repository layout table and the end-to-end commands from today's `README.md` (`scripts/e2e.ts`, `e2e-release.ts`, `e2e-without-debugger.ts`, what they need), how to run the host checks (`bun test packages`, `bash packages/debugger/scripts/test-cpp.sh`, `bash docs/examples/run.sh`), and the TypeScript note (package-local 5.9.3; the root `bunx tsc` is 7.0.2).

**3. `docs/README.md` (app authors), `docs/THIRD_PARTY.md` → retitle for library authors ("Make your library debuggable"), `docs/PROTOCOL.md` (tool authors):** rewrite each to be concise:
- Lead with the shortest path to a working result (install, register, see it work), then reference material.
- `THIRD_PARTY.md` covers both JS-only libraries (`registerDomain`, `emit`, `sendBlob` from the facade) and native modules (the optional C interface). Put the JS path first; it's the common case.
- Keep every fact a reader needs: the C ABI contract (threads, copying, reply exactly once, `version`/`size` checks), Android `--undefined`, vendor-prefixed domain names, the channel rules and limits for tools, matching replies by `id`, `/tool` reachable on the LAN.
- Drop: history, rationale, spike references, internal task or deviation ids (`D-8`, `T10a`), spec section numbers, and repetition between the three docs (link instead).
- Known limits: keep only real current ones (emulator latency through `adb reverse`; Android `ws://` only). Leave the iOS connect timeout and the dead-network notes for now: another task (T13) is changing them, and the orchestrator updates those lines after it merges. Don't mention physical devices as untested.
- Log and Screenshot are not shipped; don't present them as available.
- `packages/link/README.md` and `packages/debugger/test/device/README.md`: trim the same way.

**Style:** if a `writing-user-docs` skill is available, follow it. Otherwise: short sentences, task-first headings, second person, no marketing beyond the README pitch, no internals a reader doesn't need.

**Acceptance checks** (no devices, no native builds):
1. `bash docs/examples/run.sh` passes: snippets match their files, links resolve, examples type-check, compile and run. Update `docs/examples/` and the checker if snippets move or go away.
2. `git ls-files | xargs grep -n "SPEC.md\|§[0-9]"` finds nothing in the files you own.
3. Line counts before and after for each file you own (`wc -l`).
4. No absolute local paths, no personal data, no company names.
5. `git diff --stat main` shows only the files you own.

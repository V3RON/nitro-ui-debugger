# Link spike: simlock's link on Bun

These scripts test simlock's `src/link` at upstream commit e2a48daa, using the exported copy. Each run's
output is saved in `results/qN.txt`. Run everything from this directory. `bun install` restores
`node_modules`, which only holds typescript 5.9.3 and @types/bun 1.3.14 (used for `tsc`).

| Script | What it checks | Command |
|---|---|---|
| `q1-extract.ts` | Checks the copied files against the export. Runs the link from only its 4 files. Type-checks it with `tsc`. Runs the 5 copied simlock test files. | `bun q1-extract.ts` |
| (tests directly) | Runs the same tests. `CLIENT_MODE=ack\|none` sets the backpressure mode of the Bun client adapter. | `cd extracted && bun test --timeout 30000 src/link` |
| `q2-transport.ts` | Sends text and binary both ways over the Bun adapters, raw and through a link. Reports `unsentBytes` and `onSent`. | `bun q2-transport.ts` |
| `q3-priority.ts` | Uses 2 processes. Streams 50 MB while a ping goes out every 10 ms. | `bun q3-priority.ts`, `RATE_MBPS=20 bun q3-priority.ts` (slow reader), `PROXY_MBPS=20 bun q3-priority.ts` (slow network) |
| `q4-relay.ts` | Uses 3 processes: device, hub and tool. Relays 20 MB, rewrites the channel id and measures backpressure. | `bun q4-relay.ts` (tool reads 1 MB/s), `SERVER_MODE=buffered bun q4-relay.ts`, `TOOL_MBPS=0 bun q4-relay.ts` |
| `q5/` | Checks that the C++ envelope matches TS byte for byte. | `bun q5/gen-golden.ts && clang++ -std=c++17 -Wall -Wextra -O2 -o q5/check_golden q5/check_golden.cpp && ./q5/check_golden q5/golden.json` |
| typecheck | Type-checks all spike code. | `./node_modules/.bin/tsc -p tsconfig.json` |

## Layout

- `extracted/src/link/`: the link files, copied verbatim from the export, except for 2 files:
  - `link-channels.test.ts`: one test body is edited. Search for `SPIKE EDIT`.
  - `test-websocket.ts`: replaced with a version built on the Bun adapters. The original is kept as `test-websocket.orig.ts.txt`.
- `extracted/src/ports/`: the ports the link needs.
  - `clock/` is verbatim.
  - `link/` and `logging/` are trimmed to the type declarations plus the in-memory pair the tests use.
- `extracted/shims/vi-preload.ts` and `extracted/bunfig.toml`: `bun test` already maps `vitest` to `bun:test`. The preload adds `vi.waitFor`, `vi.stubGlobal` and `vi.unstubAllGlobals`.
- `adapters/bun-ws.ts`: `UplinkTransportConnection` for `Bun.serve` (`BunServerTransport`) and for Bun's client `WebSocket` (`BunClientTransport`).
  - Server modes: `buffered` uses `getBufferedAmount` plus `drain`. `ack` uses a ping/pong byte-count acknowledgement.
  - Client modes: `ack` (the same ping/pong scheme) and `none`.
- `lib/common.ts`: shared helpers.
- `lib/throttle-proxy.ts`: a TCP proxy that caps bandwidth.
- `q5/link_envelope.hpp`: the envelope in standalone C++17, header only.
- `q5/check_golden.cpp`: a minimal JSON reader plus the comparison.
- `q5/golden.json`: 335 vectors generated from the TS code.

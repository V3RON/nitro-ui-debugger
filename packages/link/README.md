# nitro-ui-debugger-link

JSON text and binary byte channels over one WebSocket, JSON first (SPEC §5.4, §5.5). Taken from
simlock (see `NOTICE`). Private workspace package.

## `nitro-ui-debugger-link`

Runs anywhere with WHATWG streams, including a browser.

**Link**

- `createLink(transport, { end, clock, logger, generateId?, firstChannelNumber? })` →
  `LinkConnection`. `end` is `"worker"` for the side that dialed (odd channel numbers) and
  `"gateway"` for the side that accepted (even).
- `LinkConnection`: `write(text)`, `onData`, `onClose`, `onError`, `close()`, `closed`,
  `openChannel({ signal })`, `acceptChannel(id)`.
- `SystemClock`, and the types `Clock`, `Logger`, `UplinkTransportConnection`, `IpcConnection`,
  `LinkOptions`.

**Channel**

- `LinkChannel`: `id`, `readable`, `writable`, `abort(reason?)`, `credit`, `whenCredit()`.
- `LinkChannelError.reason`: `aborted`, `invalid`, `not-accepted`, `stalled`, `closed`, `stopped`.

To hand a channel over, open it, then name its `id` in a message. The peer calls `acceptChannel(id)`
in the handler for that message; the channel is already there.

**Envelope** (`[type: u8][channel: u32 BE][payload]`)

- `ENVELOPE` (`OPEN`, `DATA`, `END`, `STOP`, `CREDIT`, `RESET`), `MAX_DATA_BYTES` (64 KiB),
  `CHANNEL_WINDOW` (4 MiB), `MAX_CHANNEL_NUMBER`, `KIB`.
- `encodeEnvelope`, `encodeCredit`, `encodeReset`, `parseEnvelope`, `parseCredit`,
  `parseResetReason`, `parseChannelId`, `isEnvelopeType`, `isChannelId`, `utf8Length`.

**Limits** (fixed, both ends must agree)

- 64 open channels per side. A 65th `openChannel` waits; a 65th `OPEN` from the peer is dropped.
- A channel must be accepted within 30 s.
- A writer waiting for credit fails as `stalled` after 60 s.
- Text has no flow control. Bound what you queue for a slow peer.

## `nitro-ui-debugger-link/bun`

Transports for Bun. `unsentBytes` is bytes sent minus bytes the peer acknowledged by pong, so a peer
must answer a ping with a pong carrying the same payload.

- `BunClientTransport.connect(url, options?)` for the dialing end.
- `bunWebSocketHandlers(accept)` for `Bun.serve({ websocket })`; `accept(transport, ws)` gets a
  `BunServerTransport` per socket. `ws.data` stays yours.

Call `createLink` as soon as you get a transport. `write` resolves when the peer has acknowledged the
message, or the connection closed. The server transport closes the connection if Bun drops a message
for going over `backpressureLimit`, so set that above the most text you queue for one peer.

```ts
import { createLink, SystemClock } from "nitro-ui-debugger-link";
import { bunWebSocketHandlers } from "nitro-ui-debugger-link/bun";

Bun.serve({
  fetch: (request, server) => (server.upgrade(request, { data: {} }) ? undefined : new Response(null, { status: 426 })),
  websocket: bunWebSocketHandlers((transport) => {
    const link = createLink(transport, { end: "gateway", clock: new SystemClock(), logger });
    link.onData(handle);
  }),
});
```

## Checks

Type-check with the package's own TypeScript 5.9.3; `bunx tsc` at the repo root resolves to 7.0.2.

```sh
bun test packages/link
packages/link/node_modules/.bin/tsc --noEmit -p packages/link
```

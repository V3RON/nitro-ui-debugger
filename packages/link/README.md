# nitro-ui-debugger-link

JSON text and binary channels over one WebSocket, with text sent first. A private workspace package; add it as `workspace:*`. Includes code from simlock (see [`NOTICE`](NOTICE)).

For a tool that talks to the hub, start from [Build a tool](../../docs/PROTOCOL.md).

## `nitro-ui-debugger-link`

Runs anywhere with WHATWG streams, including a browser.

- `createLink(transport, { end, clock, logger, generateId?, firstChannelNumber? })` returns a `LinkConnection`. `end` is `"worker"` for the side that dialed (odd channel numbers) and `"gateway"` for the side that accepted (even).
- `LinkConnection`: `write(text)`, `onData`, `onClose`, `onError`, `close()`, `closed`, `openChannel({ signal })`, `acceptChannel(id)`.
- `LinkChannel`: `id`, `readable`, `writable`, `abort(reason?)`, `credit`, `whenCredit()`.
- `LinkChannelError.reason`: `aborted`, `invalid`, `not-accepted`, `stalled`, `closed`, `stopped`.

To hand over a channel, open it, then name its `id` in a message. The peer calls `acceptChannel(id)` in the handler for that message.

The package also exports `SystemClock` and the frame encoding: see [`src/index.ts`](src/index.ts) and [the frame format](../../docs/PROTOCOL.md#binary-frame-format).

### Limits

Both ends must agree on these.

- 64 open channels per side. A 65th `openChannel` waits; a 65th `OPEN` from the peer is dropped.
- A channel must be accepted within 30 s.
- A writer waiting for credit fails as `stalled` after 60 s.
- Text has no flow control. Bound what you queue for a slow peer.

## `nitro-ui-debugger-link/bun`

Transports for Bun.

- `BunClientTransport.connect(url, options?)` for the dialing end.
- `bunWebSocketHandlers(accept)` for `Bun.serve({ websocket })`. `accept(transport, ws)` gets a `BunServerTransport` per socket; `ws.data` stays yours.

Call `createLink` as soon as you get a transport. `write` resolves when the peer has acknowledged the message, or the connection closed. The peer acknowledges by answering each ping with a pong that carries the same payload.

On the server, set `backpressureLimit` above the most text you queue for one peer: the connection closes if Bun drops a message for going over it.

## Checks

```sh
bun test packages/link
packages/link/node_modules/.bin/tsc --noEmit -p packages/link
```

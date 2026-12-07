# Write a tool for the hub

A tool is any program that connects to the hub's `/tool` endpoint: an inspector, a command-line script, an agent. Through it you can list the running apps, call their domains, receive their events and bytes, and serve requests they make.

To get a hub, run an app with the debugger as described in [Use the debugger in your app](README.md).

## Connect

Open a WebSocket to `ws://127.0.0.1:9230/tool`. The port is the plugin's `port` option.

- There's no authentication. A connection with an `Origin` header is refused unless the origin is `localhost`, `127.0.0.1` or `[::1]`.
- Text frames carry one JSON message each. Binary frames carry [channels](#receive-bytes).
- The hub pings every 5 seconds and drops a connection that misses 3 pongs. WebSocket libraries answer pings for you.
- To name your tool in the hub's log, send `Hub.hello` with `{ "name": "…" }`. It's optional.

**A plain WebSocket is enough for JSON.** If you call anything that returns bytes, use the link library, or implement the [binary frames](#binary-frame-format).

The TypeScript examples run on Bun and use `nitro-ui-debugger-link` and `nitro-ui-debugger-protocol`. Neither is published to npm: add them to your tool as `workspace:*` dependencies inside this repository. [`client.ts`](examples/tool/client.ts) is a small client you can copy. [`cart-tool.ts`](examples/tool/cart-tool.ts) uses it from start to finish.

Attach your message listener as soon as the link exists. Text that arrived earlier goes to the first listener only, so use one listener and dispatch from there.

## Messages

<!-- snippet: packages/protocol/src/messages.ts -->
```ts
export type RequestMessage = Address & {
  id: number
  method: MethodName
  params?: unknown
  /** Link channel ids this message refers to; payloads use {@link ChannelRef}. */
  channels?: string[]
}

export type ResponseMessage = Address & {
  id: number
  result?: unknown
  error?: ErrorObject
  channels?: string[]
}

export type EventMessage = Address & {
  method: MethodName
  params?: unknown
  channels?: string[]
}
```

`Address` is `{ device?: string; target?: string }`.

- `id` and `method` make a request. `id` alone is a response. `method` alone is an event.
- `method` is `Domain.name`. A domain is a capital letter followed by letters and digits.
- `id` is a whole number that you choose. It only has to be unique among your own unanswered requests: two tools can both send `1`.
- `device` is a [device key](#device-keys). You set it on what you send to a device. The hub sets it on what comes from one.
- `target` is reserved. Leave it out.
- A message may not carry another kind's fields, such as `params` in a response. The hub answers a bad request with `InvalidParams`.
- One JSON message is at most 1 MiB. The hub refuses a larger one, and closes the connection with code 1009 for a frame over 16 MiB.

A request, its reply, an event, an error, and a reply with bytes:

<!-- snippet: docs/examples/messages.jsonl -->
```json
{"id":7,"method":"AcmeCart.getItems","device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
{"id":7,"result":{"items":[{"sku":"MUG-01","title":"Enamel mug","quantity":2}]},"device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
{"method":"AcmeCart.changed","params":{"items":[]},"device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
{"id":8,"error":{"code":"InvalidParams","message":"pass a known sku and a quantity"},"device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
{"id":9,"result":{"csv":{"channel":0},"byteLength":17},"channels":["3f9c1a72b4d84e0f9a51c7d2e8b60431"],"device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
```

The hub passes `params` and `result` through byte for byte. It changes only `id`, `device`, `target` and `channels`.

## Errors and timeouts

| Code | When you see it |
|---|---|
| `TargetUnavailable` | No such device, no such domain on it, or the device or its JS runtime went away before replying. |
| `MethodNotFound` | The domain exists but has no such method, or the hub has no such `Hub.*` method. |
| `InvalidParams` | A request to a device without `device`, a message the hub can't accept, or params the handler rejects. |
| `Timeout` | No reply within 10 seconds, or 5 seconds for a domain served by JavaScript. |
| `Internal` | The handler failed, returned something that isn't JSON or is over 1 MiB, or one side reads too slowly. |

A reply that arrives after `Timeout` is dropped. Domains choose which code their own failures use.

## Find devices

`Hub.listDevices` returns an array:

<!-- snippet: packages/protocol/src/domains.ts -->
```ts
export type DeviceInfo = {
  /** May carry a `#2`, `#3`… suffix when two live devices share a key (§4.3). */
  deviceKey: string
  name: string
  platform: Platform
  appId: string
  connected: boolean
  /** Labels from `hello` (§4.3); not part of the key. */
  model: string
  osVersion: string
  /** Simulators only: matches `simctl` (§4.3). */
  simulatorUdid?: string
  /** Android emulators only (§4.3). */
  avdName?: string
  domains: DomainInfo[]
  targets: TargetInfo[]
}
```

`domains` is everything the device serves now. `targets` lists its JavaScript runtimes, each as `{ target: "js", generation, domains }`. `connected` is always `true`: a device that disconnects leaves the list. To pick a particular device, match `simulatorUdid` or `avdName`.

The hub also tells every tool about changes, without asking:

| Event | Params | When |
|---|---|---|
| `Hub.deviceAdded` | a `DeviceInfo` | A device connected. |
| `Hub.deviceRemoved` | `{ deviceKey }` | It disconnected. |
| `Device.domainAdded` | `{ name, version, target?, generation? }` | A domain appeared, or moved to a new JS runtime. `target` and `generation` are set for JavaScript domains. |
| `Device.domainRemoved` | `{ name }` | A domain went away. |
| `Target.created` | `{ target: "js", generation }` | A JS runtime started. |
| `Target.destroyed` | `{ target: "js", generation }` | It ended, usually because of a reload. |

All carry `device`.

### Don't assume a domain is there at once

A device's `Hub.deviceAdded` usually lists only its native domains. JavaScript domains follow as `Device.domainAdded`. Wait for the domain you need.

### Track domains by name

- Remove a domain on `Device.domainRemoved`; add or replace it on `Device.domainAdded`. Ignore `Target.*` for this.
- On a reload, the old runtime's domains are removed, then `Target.destroyed` follows. **The new runtime's `Target.created` and `Device.domainAdded` can arrive in between.**
- A new runtime can also take over a name with `Device.domainAdded` before you saw it removed.
- When a device connects, the hub tells you about the runtimes it already has. You get `Target.destroyed` only for runtimes whose `Target.created` that connection saw.
- A device that disconnects sends no `Target.destroyed`, only `Hub.deviceRemoved`.

[`devices.ts`](examples/tool/devices.ts) keeps a list this way:

<!-- snippet: docs/examples/tool/devices.ts -->
```ts
  function apply({ method, params, device: key }: EventMessage): void {
    if (method === 'Hub.deviceAdded') add(params as DeviceInfo)
    else if (method === 'Hub.deviceRemoved') devices.delete((params as DeviceRemovedParams).deviceKey)
    // Track domains by name. After a reload, the new runtime's `domainAdded` can arrive before the
    // old runtime's `Target.destroyed`, so don't clear domains when a `Target.*` event arrives.
    else if (method === 'Device.domainAdded') devices.get(key!)?.domains.add((params as DomainAddedParams).name)
    else if (method === 'Device.domainRemoved') devices.get(key!)?.domains.delete((params as DomainRemovedParams).name)
    else return
    changed()
  }

  // Listen first. The list covers every event sent before its reply, so replacing the map is safe.
  tool.onEvent(apply)
  const { result } = await tool.request('Hub.listDevices')
```

## Device keys

A device key is 40 hexadecimal characters that the hub derives from the platform, the device's own id and the app id. One app on one device keeps its key across reloads and restarts. Don't parse it. Reinstalling an app can change it.

- **Two live devices with the same identity**, such as two copies of one Android emulator image, get `<key>` and `<key>#2`. A suffix can change between restarts.
- **A restarted app** takes over its old key: you see `Hub.deviceRemoved` and then `Hub.deviceAdded` for it.
- **A key can be handed over.** After a network hiccup, an app can reconnect before the hub notices its old connection is dead, and get `#2` for a while. When the old connection goes, the app takes the plain key back: you see `Hub.deviceRemoved` for `#2`, then `Hub.deviceAdded` for the plain key.

When a key is handed over:
- Your enabled domains move with it. A later `disable` sent to the old key still reaches them.
- A new request sent to the old key gets `TargetUnavailable`.
- Replies and events for a request already in flight carry the new `device` value. **Match replies by `id`, never by `device`.**

## Call a device

Send a request with `device`:

<!-- snippet: docs/examples/tool/cart-tool.ts -->
```ts
const { result: before } = await tool.request('AcmeCart.getItems', undefined, device)
```

Which methods exist depends on the app and its modules. `Device.state` works on every device and returns diagnostic data: don't depend on its shape.

## Receive events

A device's events reach you only after you enable the domain on that device. Send `<Domain>.enable`, and `<Domain>.disable` when you're done.

<!-- snippet: docs/examples/tool/cart-tool.ts -->
```ts
// Events arrive only for domains you enabled, and only from that device.
const stop = tool.onEvent((event) => {
  if (event.method === 'AcmeCart.changed' && event.device === device) console.log('changed', JSON.stringify(event.params))
})
await tool.request('AcmeCart.enable', undefined, device)
```

- Enabling is by name. You can enable a domain before the device serves it.
- The device is told only about the first tool to enable a domain and the last to disable it. So don't expect a fresh snapshot just because you enabled.
- Disconnecting disables everything you enabled.
- If the device disconnects and comes back with the same key, your enables still stand. If the **hub** restarts, connect and enable again.
- Events are best effort. If you read too slowly, the hub drops events rather than queue them without limit.

## Send events to a device

Send an event with `device`. A native module that subscribed to that name receives it. JavaScript domains can't listen.

<!-- snippet: docs/examples/tool/client.ts -->
```ts
    /** Sends an event to a device. Native modules there can subscribe to it. */
    emit(method: string, params: unknown, device: string) {
      send({ method, params, device })
    },
```

## Serve requests from devices

Claim a domain with `Hub.registerDomain` and `{ "name": "AcmeCatalog" }`. Requests that devices make to it arrive with `device` set. Reply with the same `id` within 10 seconds.

From [`catalog-tool.ts`](examples/tool/catalog-tool.ts):

<!-- snippet: docs/examples/tool/catalog-tool.ts -->
```ts
await tool.serve('AcmeCatalog', (request) => {
  // `request.device` says which device is asking.
  const { sku } = request.params as { sku: string }
  console.log(`lookup ${sku} for ${request.device}`)
  return { sku, price: prices[sku] ?? null }
})
```

A name belongs to one tool at a time, until that tool disconnects. The reserved names and a name another tool holds are refused with `InvalidParams`. If no tool serves a domain, the device's request fails with `TargetUnavailable`.

## Receive bytes

Large or binary data travels on **channels**, beside the JSON. A reply lists channel ids in `channels`, and its payload points at one by position: `{ "channel": 0 }` means `channels[0]`.

With the link library, accept each channel as the message arrives:

<!-- snippet: docs/examples/tool/client.ts -->
```ts
    const message = JSON.parse(text) as Message
    // Accept channels here, as the message arrives. An unaccepted channel is reset after 30 s.
    const channels = (message.channels ?? []).map((id) => link.acceptChannel(id))
```

Then read it to the end:

<!-- snippet: docs/examples/tool/client.ts -->
```ts
export async function readChannel(channel: LinkChannel): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  const reader = channel.readable.getReader()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  // Leave `channel.writable` alone: the device already stopped it, so closing it would reject.
  return Buffer.concat(chunks)
}
```

### Closing a channel

- **A blob** (bytes a handler attached to its reply) arrives already stopped in your direction. Its `writable` errors with `stopped` and `writable.close()` rejects. **Don't close it**; reading it to the end is all you do. In this version, every channel from a device is a blob.
- **Any other channel that you only read:** close its `writable`, or the channel stays open and keeps its slot.
- **A channel you don't want:** call `abort()`.

### Limits

| Limit | What happens |
|---|---|
| 64 open channels per side on one connection | All devices share the 64 channels the hub can open toward your tool. A reply that needs one more waits up to 20 seconds, then fails with `TargetUnavailable`. |
| 30 seconds to accept a channel | It's reset. |
| 60 seconds without reading, while the sender waits on you | The channel is reset as `stalled`. A breakpoint in your tool can do this. |
| Text has no flow control | The hub holds a limited amount of unread JSON for you, then drops events and fails replies with `Internal`. Keep reading. |

If the device disconnects, its channels fail on your side.

### Binary frame format

You only need this without the link library. Each binary frame is `[type: 1 byte][channel number: 4 bytes, big-endian][payload]`.

| Type | Name | Payload | Meaning |
|---|---|---|---|
| 1 | `OPEN` | the channel id, `[A-Za-z0-9-]{1,32}` | A new channel. It arrives before the JSON message that names it. |
| 2 | `DATA` | up to 64 KiB | Bytes. |
| 3 | `END` | none | The sender sends no more. |
| 4 | `STOP` | none | Stop sending to me. Answer with `END`. |
| 5 | `CREDIT` | 4 bytes, big-endian | How many more bytes the other side may send. |
| 6 | `RESET` | 1 byte: 1 aborted, 2 stalled, 3 not accepted, 4 invalid | The channel failed. The connection stays up. |

- The hub numbers its channels with even numbers; a tool uses odd ones. Numbers aren't reused on a connection.
- Each direction may have 4 MiB outstanding. Send `CREDIT` for the bytes you have consumed.
- A channel is finished, and its slot free, when both directions have ended. **After a blob's `STOP`, send your `END`.**
- JSON and channel data share one socket. If you send large data yourself, don't let it queue ahead of your JSON.

## Hub methods

Send these without `device`.

| Method | Params | Result |
|---|---|---|
| `Hub.hello` | `{ name }` | `{}` |
| `Hub.listDevices` | none | `DeviceInfo[]` |
| `Hub.registerDomain` | `{ name }` | `{}` |
| `Hub.time` | none | `{ now }`, in milliseconds since 1970 |

## What isn't there

No `Log` or `Screenshot` domain is built in, and `Network` and `ViewTree` are only reserved names. There's no Chrome DevTools Protocol and no JavaScript debugger.

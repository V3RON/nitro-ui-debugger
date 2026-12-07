# Build a tool

A tool is any program that connects to the hub: a DevTools panel, a CLI, an AI agent. It lists the running apps, calls their domains, receives their events and bytes, and can serve requests they make.

## Try it

[Run an app with the debugger](README.md), then from the repository root:

```sh
bun docs/examples/tool/list-devices.ts
```

It prints each device and its domains. A **domain** is a named group of requests and events that the app or one of its libraries serves.

## Connect

Open a WebSocket to `ws://127.0.0.1:9230/tool`. The port is the plugin's `port` option.

- Text frames carry one JSON message each. Binary frames carry [channels](#receive-bytes). A plain WebSocket is enough until you call something that returns bytes.
- There's no authentication, and the hub listens on all network interfaces, so `/tool` is reachable from your local network. A connection with an `Origin` header is refused unless it's `localhost`, `127.0.0.1` or `[::1]`.
- The hub pings every 2 seconds and drops a connection that misses 3 pongs, so a tool stopped for more than about 6 seconds (a breakpoint, for example) is dropped. WebSocket libraries answer for you.

The TypeScript examples run on Bun and use `nitro-ui-debugger-link` and `nitro-ui-debugger-protocol`. Neither is on npm: add them as `workspace:*` dependencies inside this repository. Copy [`client.ts`](examples/tool/client.ts) to start; [`cart-tool.ts`](examples/tool/cart-tool.ts) uses it from start to finish.

With the [link library](../packages/link/README.md), attach one message listener as soon as the link exists, and dispatch from there. Text that arrived earlier goes to the first listener only.

## Call a device

Send a request with the device's key in `device`:

<!-- snippet: docs/examples/tool/cart-tool.ts -->
```ts
const { result: before } = await tool.request('AcmeCart.getItems', undefined, device)
```

The methods depend on the app and its libraries. The one built into every device is `Device.state`, which returns diagnostic data: don't depend on its shape.

## Find devices

`Hub.listDevices` returns an array of:

| Field | |
|---|---|
| `deviceKey` | What you send in `device`. See [device keys](#device-keys). |
| `name`, `platform`, `appId` | `platform` is `ios` or `android`. |
| `model`, `osVersion` | |
| `simulatorUdid`, `avdName` | Only on iOS Simulators and Android emulators. Use them to pick a particular one. |
| `domains` | Everything the device serves now, as `{ name, version }`. |
| `targets` | Its JavaScript runtimes, as `{ target: "js", generation, domains }`. |
| `connected` | Always `true`: a device that disconnects leaves the list. |

The hub also sends every tool these events. All carry `device`.

| Event | Params | When |
|---|---|---|
| `Hub.deviceAdded` | a device, as above | It connected. |
| `Hub.deviceRemoved` | `{ deviceKey }` | It disconnected. |
| `Device.domainAdded` | `{ name, version, target?, generation? }` | A domain appeared, or moved to a new JS runtime. `target` and `generation` are set for JavaScript domains. |
| `Device.domainRemoved` | `{ name }` | A domain went away. |
| `Target.created` | `{ target: "js", generation }` | A JS runtime started. |
| `Target.destroyed` | `{ target: "js", generation }` | It ended, usually because of a reload. |

**Wait for the domain you need.** `Hub.deviceAdded` usually lists only native domains; JavaScript domains follow as `Device.domainAdded`.

**Track domains by name**, using `Device.domainAdded` and `Device.domainRemoved` only:

- On a reload, the new runtime's `Target.created` and `Device.domainAdded` can arrive before the old runtime's `Target.destroyed`.
- A new runtime can take over a name before you see it removed.
- A device that disconnects sends only `Hub.deviceRemoved`, no `Target.destroyed`.

[`devices.ts`](examples/tool/devices.ts) keeps a live list:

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

A device key is 40 hexadecimal characters. One app on one device keeps its key across reloads and restarts; reinstalling can change it. Don't parse it.

- Two live devices with the same identity, such as two copies of one AVD, get `<key>` and `<key>#2`. A suffix can change between restarts.
- A restarted app takes over its old key: you see `Hub.deviceRemoved`, then `Hub.deviceAdded`.
- After a network hiccup, an app can get `#2` for a while. When the hub drops the old connection, you see `Hub.deviceRemoved` for `#2`, then `Hub.deviceAdded` for the plain key.

When a key changes like that, your enabled domains move with it, and a `disable` sent to the old key still works. A new request to the old key gets `TargetUnavailable`. Replies and events for a request in flight carry the new `device`, so **match replies by `id`, never by `device`**.

## Receive events

Enable a domain on a device with `<Domain>.enable`, and send `<Domain>.disable` when you're done:

<!-- snippet: docs/examples/tool/cart-tool.ts -->
```ts
// Events arrive only for domains you enabled, and only from that device.
const stop = tool.onEvent((event) => {
  if (event.method === 'AcmeCart.changed' && event.device === device) console.log('changed', JSON.stringify(event.params))
})
await tool.request('AcmeCart.enable', undefined, device)
```

- You can enable a domain before the device serves it.
- The device only hears about the first tool to enable a domain and the last to disable it, so don't expect a fresh snapshot.
- Your enables survive a device reconnecting with the same key. After a hub restart, connect and enable again. Disconnecting disables them all.
- Events are best effort. If you read too slowly, the hub drops them.

## Send events to a device

Send an event with `device`. Native modules that subscribed to the name receive it; JavaScript domains can't listen.

<!-- snippet: docs/examples/tool/client.ts -->
```ts
    /** Sends an event to a device. Native modules there can subscribe to it. */
    emit(method: string, params: unknown, device: string) {
      send({ method, params, device })
    },
```

## Serve requests from devices

Claim a domain with `Hub.registerDomain` and `{ "name": "AcmeCatalog" }`. Requests from devices arrive with `device` set. Reply with the same `id` within 10 seconds.

<!-- snippet: docs/examples/tool/catalog-tool.ts -->
```ts
await tool.serve('AcmeCatalog', (request) => {
  // `request.device` says which device is asking.
  const { sku } = request.params as { sku: string }
  console.log(`lookup ${sku} for ${request.device}`)
  return { sku, price: prices[sku] ?? null }
})
```

A name belongs to one tool until it disconnects. Reserved names and names another tool holds are refused with `InvalidParams`.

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

- `id` and `method` make a request, `id` alone a response, `method` alone an event.
- `method` is `Domain.name`. A domain is a capital letter followed by letters and digits.
- `id` is a whole number you choose, unique among your own unanswered requests.
- `device` is a device key. You set it on what you send to a device; the hub sets it on what comes from one.
- `target` is reserved. Leave it out.
- Don't mix fields of two kinds, such as `params` in a response. The hub answers a bad request with `InvalidParams`.
- A JSON message is at most 1 MiB. The hub refuses a larger one, and closes the connection with code 1009 for a frame over 16 MiB.

A request, its reply, an event, an error, and a reply with bytes:

<!-- snippet: docs/examples/messages.jsonl -->
```json
{"id":7,"method":"AcmeCart.getItems","device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
{"id":7,"result":{"items":[{"sku":"MUG-01","title":"Enamel mug","quantity":2}]},"device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
{"method":"AcmeCart.changed","params":{"items":[]},"device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
{"id":8,"error":{"code":"InvalidParams","message":"pass a known sku and a quantity"},"device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
{"id":9,"result":{"csv":{"channel":0},"byteLength":17},"channels":["3f9c1a72b4d84e0f9a51c7d2e8b60431"],"device":"5f0c0d9a6f4a2d1b8e3c7a9d0b1e2f3a4c5d6e7f"}
```

## Errors and timeouts

| Code | When you see it |
|---|---|
| `TargetUnavailable` | No such device or domain, or the device or its JS runtime went away before replying. |
| `MethodNotFound` | The domain or the hub has no such method. |
| `InvalidParams` | A request to a device without `device`, a message the hub can't accept, or params the handler rejects. |
| `Timeout` | No reply within 10 seconds, or 5 seconds from a JavaScript domain. A later reply is dropped. |
| `Internal` | The handler failed, returned something that isn't JSON or is over 1 MiB, or one side reads too slowly. |

Domains choose the codes for their own failures.

## Hub methods

Send these without `device`.

| Method | Params | Result |
|---|---|---|
| `Hub.hello` | `{ name }`, to name your tool in the hub's log. Optional. | `{}` |
| `Hub.listDevices` | none | an array of devices |
| `Hub.registerDomain` | `{ name }` | `{}` |
| `Hub.time` | none | `{ now }`, in milliseconds since 1970 |

## Receive bytes

Binary data travels on **channels**, beside the JSON. A reply lists channel ids in `channels`, and its payload points at one by position: `{ "channel": 0 }` means `channels[0]`.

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

### Close channels

- **A blob** (bytes a handler attached to its reply) arrives already stopped in your direction. Read it to the end and **don't close its `writable`**: `close()` rejects. Every channel from a device is a blob.
- **Any other channel you only read:** close its `writable`, or it stays open and keeps its slot.
- **A channel you don't want:** call `abort()`.

### Channel limits

| Limit | What happens |
|---|---|
| 64 open channels per side on one connection | All devices share your 64. A reply that needs one more waits up to 20 seconds, then fails with `TargetUnavailable`. |
| 30 seconds to accept a channel | It's reset. |
| 60 seconds without reading while the sender waits | It's reset as `stalled`. |
| Text has no flow control | The hub holds a limited amount of unread JSON, then drops events and fails replies with `Internal`. Keep reading. |

If the device disconnects, its channels fail on your side.

### Binary frame format

You need this only without the link library. Each binary frame is `[type: 1 byte][channel number: 4 bytes, big-endian][payload]`.

| Type | Name | Payload | Meaning |
|---|---|---|---|
| 1 | `OPEN` | the channel id, `[A-Za-z0-9-]{1,32}` | A new channel. It arrives before the JSON message that names it. |
| 2 | `DATA` | up to 64 KiB | Bytes. |
| 3 | `END` | none | The sender sends no more. |
| 4 | `STOP` | none | Stop sending to me. Answer with `END`. |
| 5 | `CREDIT` | 4 bytes, big-endian | How many more bytes the other side may send. |
| 6 | `RESET` | 1 byte: 1 aborted, 2 stalled, 3 not accepted, 4 invalid | The channel failed. The connection stays up. |

- The hub's channel numbers are even; yours are odd. Numbers aren't reused on a connection.
- Each direction may have 4 MiB outstanding. Send `CREDIT` for the bytes you've consumed.
- A channel is finished, and its slot free, when both directions have ended. **After a blob's `STOP`, send your `END`.**
- JSON and channel data share one socket. If you send large data, don't let it queue ahead of your JSON.

## Not included

There's no Chrome DevTools Protocol and no JavaScript debugger.

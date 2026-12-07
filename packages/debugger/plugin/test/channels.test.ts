// Channels relayed through the hub (§5.5).
import { describe, expect, it } from 'bun:test'
import type { LinkChannel } from 'nitro-ui-debugger-link'

import { connectDevice, connectTool, hubFixture, until, type Client } from './harness'

const MiB = 1024 * 1024

function pattern(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) bytes[i] = (i * 31 + (i >> 12)) & 0xff
  return bytes
}

async function send(channel: LinkChannel, bytes: Uint8Array): Promise<void> {
  const writer = channel.writable.getWriter()
  await writer.write(bytes)
  await writer.close()
}

async function receive(channel: LinkChannel): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  for await (const chunk of channel.readable as unknown as AsyncIterable<Uint8Array>) chunks.push(chunk.slice())
  return new Uint8Array(await new Blob(chunks as Uint8Array<ArrayBuffer>[]).arrayBuffer())
}

const open = (client: Client) => client.link.openChannel({ signal: new AbortController().signal })

/** Accepts the channels of the next matching message inside its handler, as a real peer must. */
function acceptOnArrival(client: Client, match: (m: Record<string, any>) => boolean) {
  return new Promise<{ message: Record<string, any>; channels: LinkChannel[] }>((resolve, reject) => {
    client.onMessage = (message) => {
      if (!match(message)) return
      client.onMessage = undefined
      try {
        // Throws unless the OPEN arrived before the JSON that names it.
        resolve({ message, channels: message.channels.map((id: string) => client.link.acceptChannel(id)) })
      } catch (error) {
        reject(error)
      }
    }
  })
}

describe('relayed channels', () => {
  it('carries several MiB from device to tool, rewriting only channels[]', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    const data = [pattern(9 * MiB), pattern(100_000).reverse()]

    const id = tool.request('Heap.snapshot', undefined, { device: device.key })
    const request = await device.next((m) => m.method === 'Heap.snapshot')
    const arrival = acceptOnArrival(tool, (m) => m.id === id)
    const outbound = [await open(device), await open(device)]
    const result = { snapshot: { channel: 0 }, index: { channel: 1 } }
    device.send({ id: request.id, result, channels: outbound.map((c) => c.id) })
    device.send({ method: 'Target.created', params: { target: 'js', generation: 1 } })
    const sent = outbound.map((channel, i) => send(channel, data[i]!))

    const { message, channels } = await arrival
    expect(message).toEqual({ id, result, device: device.key, channels: channels.map((c) => c.id) })
    expect(message.channels).not.toEqual(outbound.map((c) => c.id))
    for (const channel of channels) void channel.writable.close()
    const received = await Promise.all(channels.map(receive))
    await Promise.all(sent)
    expect(received.map((bytes, i) => Buffer.from(bytes).equals(data[i]!))).toEqual([true, true])
    // The event sent after the reply arrives after it.
    await tool.next((m) => m.method === 'Target.created')
    expect(tool.all.findIndex((m) => m.id === id)).toBeLessThan(tool.all.findIndex((m) => m.method === 'Target.created'))
    await until(() => hub.hub.relayedChannels === 0, 'the relay to finish')
  }, 20_000)

  it('carries a channel from tool to device', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    const data = pattern(5 * MiB)

    const arrival = acceptOnArrival(device, (m) => m.method === 'Files.write')
    const upload = await open(tool)
    tool.request('Files.write', { body: { channel: 0 } }, { device: device.key, channels: [upload.id] })
    const sent = send(upload, data)
    const { message, channels } = await arrival
    expect(message.device).toBeUndefined()
    void channels[0]!.writable.close()
    expect(Buffer.from(await receive(channels[0]!)).equals(data)).toBe(true)
    await sent
  }, 20_000)

  it('a device that leaves aborts the channels it was sending', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)

    const id = tool.request('Heap.snapshot', undefined, { device: device.key })
    const request = await device.next((m) => m.method === 'Heap.snapshot')
    const arrival = acceptOnArrival(tool, (m) => m.id === id)
    const outbound = await open(device)
    device.send({ id: request.id, result: {}, channels: [outbound.id] })
    const writer = outbound.writable.getWriter()
    await writer.write(pattern(1000))
    const { channels } = await arrival
    const reader = channels[0]!.readable.getReader()
    expect((await reader.read()).done).toBe(false)
    expect(hub.hub.relayedChannels).toBe(1)

    await device.link.close()
    await expect(reader.read()).rejects.toThrow('aborted')
    expect(hub.hub.relayedChannels).toBe(0)
  })

  it('a tool that leaves aborts the channel back to the device', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)

    const id = tool.request('Heap.snapshot', undefined, { device: device.key })
    const request = await device.next((m) => m.method === 'Heap.snapshot')
    const arrival = acceptOnArrival(tool, (m) => m.id === id)
    const outbound = await open(device)
    device.send({ id: request.id, result: {}, channels: [outbound.id] })
    await arrival
    const reader = outbound.readable.getReader()

    await tool.link.close()
    await expect(reader.read()).rejects.toThrow('aborted')
  })

  it('frees the channels of a message that goes nowhere', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)

    const outbound = await open(device)
    const reader = outbound.readable.getReader()
    device.send({ method: 'Nobody.listens', params: {}, channels: [outbound.id] })
    await expect(reader.read()).rejects.toThrow('aborted')
  })

  it('aborts only the channels of a message dropped for a slow tool', async () => {
    const hub = await hubFixture({ maxQueuedJsonBytes: 8_000 })
    const [one, two] = [await connectDevice(hub), await connectDevice(hub, { stableId: 'stable-2' })]
    const tool = await connectTool(hub)

    const healthy = tool.request('Heap.snapshot', undefined, { device: one.key })
    const first = await one.next((m) => m.method === 'Heap.snapshot')
    const arrival = acceptOnArrival(tool, (m) => m.id === healthy)
    const transfer = await open(one)
    one.send({ id: first.id, result: {}, channels: [transfer.id] })
    const writer = transfer.writable.getWriter()
    await writer.write(pattern(1000))
    const { channels } = await arrival
    const reader = channels[0]!.readable.getReader()
    expect((await reader.read()).value).toHaveLength(1000)

    // Bigger than the whole queue, so the hub opens its channel and then has to drop it.
    const doomed = tool.request('Heap.snapshot', undefined, { device: two.key })
    const second = await two.next((m) => m.method === 'Heap.snapshot')
    const lost = await open(two)
    const lostReader = lost.readable.getReader()
    two.send({ id: second.id, result: 'x'.repeat(20_000), channels: [lost.id] })
    expect((await tool.response(doomed)).error.code).toBe('Internal')
    await expect(lostReader.read()).rejects.toThrow('aborted')

    await writer.write(pattern(2000))
    expect((await reader.read()).value).toHaveLength(2000)
    await writer.close()
    expect((await reader.read()).done).toBe(true)
  })

  it('makes a 65th channel wait for a free slot on the destination', async () => {
    const hub = await hubFixture()
    const [one, two] = [await connectDevice(hub), await connectDevice(hub, { stableId: 'stable-2' })]
    const tool = await connectTool(hub)

    // One device fills all 64 slots of the hub's link to the tool.
    const full = tool.request('Heap.snapshot', undefined, { device: one.key })
    const first = await one.next((m) => m.method === 'Heap.snapshot')
    const arrival = acceptOnArrival(tool, (m) => m.id === full)
    const held: LinkChannel[] = []
    for (let n = 0; n < 64; n++) held.push(await open(one))
    one.send({ id: first.id, result: {}, channels: held.map((c) => c.id) })
    const { channels } = await arrival

    const waiting = tool.request('Heap.snapshot', undefined, { device: two.key })
    const second = await two.next((m) => m.method === 'Heap.snapshot')
    const late = acceptOnArrival(tool, (m) => m.id === waiting)
    const extra = await open(two)
    two.send({ id: second.id, result: {}, channels: [extra.id] })
    const sent = send(extra, pattern(1000))
    await two.sync()
    await tool.sync()
    expect(tool.all.filter((m) => m.id === waiting)).toEqual([])

    // Both directions of one channel end, which frees its slot.
    const drained = receive(channels[0]!)
    await held[0]!.writable.close()
    await channels[0]!.writable.close()
    await drained
    void receive(held[0]!)

    const { channels: relayed } = await late
    void relayed[0]!.writable.close()
    expect(await receive(relayed[0]!)).toHaveLength(1000)
    await sent
  })

  it('answers InvalidParams for a channel that was never opened', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    const reply = await tool.call('Files.write', {}, { device: device.key, channels: ['nope'] })
    expect(reply.error.code).toBe('InvalidParams')
  })
})

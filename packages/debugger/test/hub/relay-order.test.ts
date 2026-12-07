// The order of what the hub sends a tool about a relayed blob (§5.4, §5.5; D-12, T4-r2): a blob's channel is
// forgotten if its `STOP` and `END` both arrive before the message that names it, so the pipes that send
// them must not start until that message is queued.
import { describe, expect, it } from 'bun:test'
import { createLink, ENVELOPE, parseEnvelope, SystemClock, type LinkChannel } from 'nitro-ui-debugger-link'
import { BunClientTransport } from 'nitro-ui-debugger-link/bun'

import { cleanup, connectDevice, hubFixture, RecordingLogger, until, type Json } from '../../plugin/test/harness'

const OPEN_LIMIT = 64
const BLOBS = 5

type Frame = { kind: 'json'; message: Json } | { kind: 'binary'; type: number; number: number; id?: string }

/** A tool that records every frame in the order it arrives, and accepts channels as a real one must. */
async function recordingTool(url: string) {
  const transport = await BunClientTransport.connect(url)
  const frames: Frame[] = []
  const replies = new Map<number, { message: Json; channels: LinkChannel[] }>()
  const failures: string[] = []
  // Registered before the link's listeners, so each frame is recorded before the link acts on it.
  transport.onData((text) => void frames.push({ kind: 'json', message: JSON.parse(text) as Json }))
  transport.onBinary((bytes) => {
    const { type, number, payload } = parseEnvelope(bytes)!
    const id = type === ENVELOPE.OPEN ? new TextDecoder().decode(payload) : undefined
    frames.push({ kind: 'binary', type, number, ...(id === undefined ? {} : { id }) })
  })
  const link = createLink(transport, { end: 'worker', clock: new SystemClock(), logger: new RecordingLogger() })
  cleanup(() => link.close())
  link.onData((text) => {
    const message = JSON.parse(text) as Json
    if (message.id === undefined || message.method !== undefined) return
    try {
      const ids = (message.channels ?? []) as string[]
      replies.set(message.id, { message, channels: ids.map((id) => link.acceptChannel(id)) })
    } catch (error) {
      failures.push(`reply ${message.id}: ${String(error)}`)
    }
  })
  const request = (id: number, method: string, device: string) => void link.write(JSON.stringify({ id, method, device }))
  return { frames, replies, failures, request }
}

async function drain(channel: LinkChannel): Promise<number> {
  const reader = channel.readable.getReader()
  let length = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return length
    length += value.length
  }
}

const open = (client: Awaited<ReturnType<typeof connectDevice>>) =>
  client.link.openChannel({ signal: new AbortController().signal })

describe('the order of a relayed blob', () => {
  it('reaches the tool as OPEN, JSON, then STOP and END, when it waited for a slot', async () => {
    const hub = await hubFixture()
    const holder = await connectDevice(hub)
    const device = await connectDevice(hub, { stableId: 'stable-2' })
    const tool = await recordingTool(hub.url('/tool'))

    // Another device's channels take all 64 slots of the hub's link to the tool.
    tool.request(1, 'Heap.snapshot', holder.key)
    const first = await holder.next((m) => m.method === 'Heap.snapshot')
    const held: LinkChannel[] = []
    for (let n = 0; n < OPEN_LIMIT; n++) held.push(await open(holder))
    holder.send({ id: first.id, result: {}, channels: held.map((channel) => channel.id) })
    await until(() => tool.replies.has(1), 'the reply that fills the link')

    // Empty blobs as the device sends them (D-12): OPEN, the reply, then STOP and END.
    const ids = Array.from({ length: BLOBS }, (_, n) => n + 2)
    for (const id of ids) {
      tool.request(id, 'Blob.get', device.key)
      const request = await device.next((m) => m.method === 'Blob.get')
      const channel = await open(device)
      device.send({ id: request.id, result: { body: { channel: 0 } }, channels: [channel.id] })
      void channel.readable.cancel()
      void channel.writable.close()
    }
    // The hub has read all of it, and none can go on yet.
    await device.sync()
    await Bun.sleep(50)
    expect(ids.filter((id) => tool.replies.has(id))).toEqual([])

    // Both directions of one held channel end, which frees its slot. Each blob frees it again.
    void held[0]!.writable.close()
    void tool.replies.get(1)!.channels[0]!.writable.close()
    void drain(held[0]!)
    void drain(tool.replies.get(1)!.channels[0]!)

    await until(() => ids.every((id) => tool.replies.has(id)) || tool.failures.length > 0, 'every blob reply', 5000)
    expect(tool.failures).toEqual([])
    for (const id of ids) {
      const { message, channels } = tool.replies.get(id)!
      expect(message.error).toBeUndefined()
      expect(await drain(channels[0]!)).toBe(0)

      const channelId = (message.channels as string[])[0]!
      const opened = tool.frames.findIndex((f) => f.kind === 'binary' && f.id === channelId)
      const { number } = tool.frames[opened] as { number: number }
      const named = tool.frames.findIndex((f) => f.kind === 'json' && f.message.id === id)
      const at = (type: number) =>
        tool.frames.findIndex((f) => f.kind === 'binary' && f.number === number && f.type === type)
      await until(() => at(ENVELOPE.STOP) >= 0 && at(ENVELOPE.END) >= 0, `STOP and END of blob ${id}`)
      expect(opened).toBeGreaterThanOrEqual(0)
      expect(named).toBeGreaterThan(opened)
      expect(at(ENVELOPE.STOP)).toBeGreaterThan(named)
      expect(at(ENVELOPE.END)).toBeGreaterThan(named)
    }
    await device.sync()
  }, 20_000)
})

// A device on a real hub that answers like the core does: it acknowledges `enable` and `disable`, answers
// other requests from `answers`, and sends a reply's bytes as blobs.
import { Client, helloMessage, type HelloOptions, type HubFixture, type Json } from '../../plugin/test/harness'

export type Answer = {
  result?: unknown
  error?: { code: string; message: string }
  blobs?: Uint8Array[]
}

/** `undefined` leaves a request unanswered. */
export type Answers = Record<string, (params: any) => Answer | undefined>

export type FakeDevice = Client & {
  key: string
  /** The methods asked of the device, in order, `enable` and `disable` included. */
  asked: string[]
  emit(method: string, params?: unknown): void
  reply(id: number, answer: Answer): Promise<void>
}

export async function fakeDevice(
  fixture: HubFixture,
  options: HelloOptions = {},
  answers: Answers = {},
): Promise<FakeDevice> {
  const watcher = await Client.connect(fixture.url('/tool'))
  await watcher.sync()
  const client = await Client.connect(fixture.url('/device'))
  const asked: string[] = []

  const reply = async (id: number, { result, error, blobs = [] }: Answer) => {
    if (blobs.length === 0) return client.send(error ? { id, error } : { id, result })
    const channels = await Promise.all(blobs.map(() => client.link.openChannel({ signal: AbortSignal.timeout(5000) })))
    client.send({ id, result, channels: channels.map((channel) => channel.id) })
    await Promise.all(
      channels.map(async (channel, index) => {
        void channel.readable.cancel()
        const writer = channel.writable.getWriter()
        await writer.write(blobs[index]!)
        await writer.close()
      }),
    )
  }

  client.onMessage = ({ id, method, params }: Json) => {
    if (method === undefined || id === undefined) return
    asked.push(method)
    const answer = /\.(enable|disable)$/.test(method)
      ? (answers[method]?.(params) ?? { result: {} })
      : answers[method]
        ? answers[method](params)
        : { error: { code: 'MethodNotFound', message: `no method ${method}` } }
    // A tool that stops reading resets the blob; the device has nothing to do about it.
    if (answer !== undefined) void reply(id, answer).catch(() => {})
  }

  client.send(helloMessage(options))
  const added = await watcher.next((m) => m.method === 'Hub.deviceAdded', 'deviceAdded')
  await watcher.link.close()
  return Object.assign(client, {
    key: added.device as string,
    asked,
    emit: (method: string, params?: unknown) => client.send({ method, params }),
    reply,
  })
}

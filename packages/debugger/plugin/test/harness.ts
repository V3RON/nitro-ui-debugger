// A real hub on a free port, with fake devices and tools on real sockets.
import { afterEach } from 'bun:test'
import { createLink, SystemClock, type LinkConnection, type Logger } from 'nitro-ui-debugger-link'
import { BunClientTransport } from 'nitro-ui-debugger-link/bun'
import { LINK_VERSION, PROTOCOL_VERSION } from 'nitro-ui-debugger-protocol'
import type { HelloParams } from 'nitro-ui-debugger-protocol'

import { FakeClock } from '../../../link/src/ports/clock/index.js'
import { startHub, type Hub, type HubOptions } from '../hub'

export { FakeClock }

export type Json = Record<string, any>

export class RecordingLogger implements Logger {
  readonly lines: string[] = []
  debug = (message: string) => void this.lines.push(`debug ${message}`)
  info = (message: string) => void this.lines.push(`info ${message}`)
  warn = (message: string) => void this.lines.push(`warn ${message}`)
  error = (message: string) => void this.lines.push(`error ${message}`)
  child = () => this
  matching(pattern: RegExp): string[] {
    return this.lines.filter((line) => pattern.test(line))
  }
}

const cleanups: (() => unknown)[] = []
export const cleanup = (task: () => unknown) => void cleanups.push(task)
afterEach(async () => {
  for (const task of cleanups.splice(0).reverse()) await task()
})

export async function until(condition: () => boolean, what = 'condition', timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await Bun.sleep(2)
  }
}

/** Heartbeats are off unless a test shortens the interval: a fake clock would outrun the pongs. */
export async function hubFixture(options: HubOptions = {}) {
  const logger = new RecordingLogger()
  const hub: Hub = startHub({ port: 0, hostname: '127.0.0.1', logger, heartbeatIntervalMs: 1e9, ...options })
  cleanup(() => hub.stop())
  const port = await hub.ready
  return { hub, logger, port, url: (path: string) => `ws://127.0.0.1:${port}${path}` }
}

export type HubFixture = Awaited<ReturnType<typeof hubFixture>>

/** A well-behaved peer: a link over Bun's WebSocket client, which answers pings itself. */
export class Client {
  /** every JSON message received, in order */
  readonly all: Json[] = []
  /** the same messages as they arrived */
  readonly texts: string[] = []
  readonly #unread: Json[] = []
  readonly errors: string[] = []
  /** runs inside the message handler, where channels must be accepted */
  onMessage: ((message: Json) => void) | undefined
  closed = false
  #nextId = 1

  private constructor(readonly link: LinkConnection) {
    link.onData((text) => {
      this.texts.push(text)
      const message = JSON.parse(text) as Json
      this.all.push(message)
      this.#unread.push(message)
      this.onMessage?.(message)
    })
    link.onClose(() => (this.closed = true))
  }

  static async connect(url: string): Promise<Client> {
    const transport = await BunClientTransport.connect(url)
    const client = new Client(
      createLink(transport, { end: 'worker', clock: new SystemClock(), logger: new RecordingLogger() }),
    )
    cleanup(() => client.link.close())
    return client
  }

  send(message: Json): void {
    this.sendText(JSON.stringify(message))
  }

  sendText(text: string): void {
    void this.link.write(text)
  }

  /** The first unread message that matches. */
  async next(match: (message: Json) => boolean, what = 'a message'): Promise<Json> {
    let found = -1
    await until(() => (found = this.#unread.findIndex(match)) >= 0, what)
    return this.#unread.splice(found, 1)[0]!
  }

  request(method: string, params?: unknown, extra: Json = {}): number {
    const id = this.#nextId++
    this.send({ id, method, ...(params === undefined ? {} : { params }), ...extra })
    return id
  }

  response(id: number): Promise<Json> {
    return this.next((m) => m.id === id && m.method === undefined, `the reply to ${id}`)
  }

  call(method: string, params?: unknown, extra: Json = {}): Promise<Json> {
    return this.response(this.request(method, params, extra))
  }

  /** The hub has read everything sent so far, and everything it sent before this reply has arrived. */
  async sync(): Promise<void> {
    await this.call('Hub.time')
  }

  received(method: string): Json[] {
    return this.all.filter((m) => m.method === method)
  }
}

let processes = 0

export type HelloOptions = Partial<HelloParams['identity']> & {
  processId?: string
  domains?: HelloParams['domains']
}

export function helloMessage(options: HelloOptions = {}): Json {
  const { processId = `process-${++processes}`, domains = [], ...identity } = options
  return {
    method: 'Device.hello',
    params: {
      protocol: PROTOCOL_VERSION,
      link: LINK_VERSION,
      connectionId: crypto.randomUUID(),
      processId,
      identity: {
        platform: 'ios',
        appId: 'com.example.app',
        stableId: 'stable-1',
        name: 'Test Phone',
        model: 'iPhone',
        osVersion: '27.0',
        pid: 1,
        ...identity,
      },
      domains,
    },
  }
}

export async function connectTool(fixture: HubFixture, name?: string): Promise<Client> {
  const tool = await Client.connect(fixture.url('/tool'))
  if (name !== undefined) await tool.call('Hub.hello', { name })
  else await tool.sync()
  return tool
}

/** A device past its hello, and the key the hub gave it. */
export async function connectDevice(
  fixture: HubFixture,
  options: HelloOptions = {},
): Promise<Client & { key: string }> {
  const watcher = await connectTool(fixture)
  const device = await Client.connect(fixture.url('/device'))
  device.send(helloMessage(options))
  const added = await watcher.next((m) => m.method === 'Hub.deviceAdded', 'deviceAdded')
  await watcher.link.close()
  return Object.assign(device, { key: added.device as string })
}

export async function listDevices(tool: Client): Promise<Json[]> {
  return (await tool.call('Hub.listDevices')).result
}

/** A WebSocket client over raw TCP, so a test can leave pings unanswered or stop reading. */
export class RawSocket {
  readonly texts: Json[] = []
  pings = 0
  closed = false
  closeCode: number | undefined
  answerPings = true
  #buffer = Buffer.alloc(0)
  #upgraded = false
  #socket: Awaited<ReturnType<typeof Bun.connect>> | undefined

  static async connect(port: number, path: string): Promise<RawSocket> {
    const raw = new RawSocket()
    raw.#socket = await Bun.connect({
      hostname: '127.0.0.1',
      port,
      socket: {
        data: (_socket, chunk) => raw.#onData(chunk),
        close: () => void (raw.closed = true),
      },
    })
    raw.#socket.write(
      `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${btoa('0123456789abcdef')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    )
    await until(() => raw.#upgraded, 'the upgrade')
    cleanup(() => raw.destroy())
    return raw
  }

  send(message: Json): void {
    this.#frame(1, Buffer.from(JSON.stringify(message)))
  }

  destroy(): void {
    this.#socket?.end()
  }

  #frame(opcode: number, payload: Buffer): void {
    const length = payload.length
    const header = length < 126 ? Buffer.from([0, length]) : Buffer.alloc(4)
    if (length >= 126) {
      header[1] = 126
      header.writeUInt16BE(length, 2)
    }
    header[0] = 0x80 | opcode
    header[1] = header[1]! | 0x80
    // An all-zero mask leaves the payload as it is.
    this.#socket!.write(Buffer.concat([header, Buffer.alloc(4), payload]))
  }

  #onData(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    if (!this.#upgraded) {
      const end = this.#buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      this.#upgraded = true
      this.#buffer = this.#buffer.subarray(end + 4)
    }
    for (;;) {
      if (this.#buffer.length < 2) return
      const opcode = this.#buffer[0]! & 0x0f
      let length = this.#buffer[1]! & 0x7f
      let start = 2
      if (length === 126) {
        if (this.#buffer.length < 4) return
        length = this.#buffer.readUInt16BE(2)
        start = 4
      } else if (length === 127) {
        if (this.#buffer.length < 10) return
        length = Number(this.#buffer.readBigUInt64BE(2))
        start = 10
      }
      if (this.#buffer.length < start + length) return
      const payload = Buffer.from(this.#buffer.subarray(start, start + length))
      this.#buffer = this.#buffer.subarray(start + length)
      if (opcode === 1) this.texts.push(JSON.parse(payload.toString()))
      if (opcode === 8) this.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : undefined
      if (opcode === 9) {
        this.pings += 1
        if (this.answerPings) this.#frame(10, payload)
      }
    }
  }
}

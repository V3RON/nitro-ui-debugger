// A TCP proxy between the devices and a hub that can go silent: it stops forwarding both ways and closes
// nothing, like a dead Wi-Fi link or a frozen `adb reverse` hop. It also reads the devices' WebSocket frames,
// so a run can say how often they pinged and with what code they closed.
import { connect, createServer, type Server, type Socket } from 'node:net'

export type DeviceClose = { at: number; code: number; reason: string }

/** Reads one device-to-hub stream: the upgrade request, then masked frames. */
function frames(onFrame: (opcode: number, payload: Buffer) => void): (chunk: Buffer) => void {
  let buffer = Buffer.alloc(0)
  let upgraded = false
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    if (!upgraded) {
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      upgraded = true
      buffer = buffer.subarray(end + 4)
    }
    while (buffer.length >= 2) {
      let length = buffer[1]! & 0x7f
      let start = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        start = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        start = 10
      }
      if (buffer.length < start + 4 + length) return
      const mask = buffer.subarray(start, start + 4)
      const payload = Buffer.from(buffer.subarray(start + 4, start + 4 + length))
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!
      onFrame(buffer[0]! & 0x0f, payload)
      buffer = buffer.subarray(start + 4 + length)
    }
  }
}

export class FreezeProxy {
  /** The close frames devices sent, forwarded or not. */
  readonly closes: DeviceClose[] = []
  /** The longest time one connection went between two pings from its device, since the last `resetPingGap`. */
  longestPingGapMs = 0
  pings = 0
  private frozen = false
  private readonly held: (() => void)[] = []
  private readonly sockets = new Set<Socket>()

  private constructor(private readonly server: Server) {}

  static async start(port: number, hubPort: number): Promise<FreezeProxy> {
    const server = createServer({ allowHalfOpen: true })
    const proxy = new FreezeProxy(server)
    server.on('connection', (device) => proxy.pipe(device, connect({ port: hubPort, host: '127.0.0.1', allowHalfOpen: true })))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, resolve)
    })
    return proxy
  }

  private pipe(device: Socket, hub: Socket): void {
    let pinged: number | undefined
    const read = frames((opcode, payload) => {
      if (opcode === 9) {
        const now = Date.now()
        if (pinged !== undefined && !this.frozen) this.longestPingGapMs = Math.max(this.longestPingGapMs, now - pinged)
        pinged = now
        this.pings += 1
      }
      if (opcode === 8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005
        this.closes.push({ at: Date.now(), code, reason: payload.subarray(2).toString() })
      }
    })
    device.on('data', read)
    for (const [from, to] of [
      [device, hub],
      [hub, device],
    ] as const) {
      this.sockets.add(from)
      // What one side did is done to the other, unless frozen: then it waits, the end of a stream included.
      from.on('data', (chunk) => this.forward(() => void (to.writable && to.write(chunk))))
      from.on('end', () => this.forward(() => to.end()))
      from.on('close', () => {
        this.sockets.delete(from)
        this.forward(() => to.destroy())
      })
      from.on('error', () => {})
    }
  }

  private forward(step: () => void): void {
    if (this.frozen) this.held.push(step)
    else step()
  }

  /** From now on nothing gets through either way, and nothing is closed. New connections get no answer. */
  freeze(): void {
    this.frozen = true
  }

  /** The path works again: what was held goes through, in order. */
  thaw(): void {
    this.frozen = false
    for (const step of this.held.splice(0)) step()
  }

  stop(): void {
    this.server.close()
    for (const socket of this.sockets) socket.destroy()
  }
}

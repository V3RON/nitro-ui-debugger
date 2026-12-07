// A fake hub that treats the device's socket badly (see README.md): fragments, pings inside a message,
// close codes, an oversized and a malformed frame, a handshake that never ends, a dropped connection and
// pings that go unanswered.
// Exits 0 once the device got through all of them, 1 on the first failure.
//
//   bun socket-check.ts [port]     default 9231
import type { Socket } from 'bun'

const port = Number(process.argv[2] ?? 9231)
const started = Date.now()
const print = (text: string) => console.log(`${((Date.now() - started) / 1000).toFixed(2).padStart(7)} s  ${text}`)
const fail = (text: string): never => {
  print(`FAILED: ${text}`)
  process.exit(1)
}
const expect = (condition: boolean, what: string) => {
  if (condition) print(`ok: ${what}`)
  else fail(what)
}

type Frame = { fin: boolean; opcode: number; payload: Buffer }

const TEXT = 1
const CONTINUATION = 0
const CLOSE = 8
const PING = 9
const PONG = 10

/** One unmasked server frame. */
function frame(opcode: number, payload: Buffer | string, fin = true): Buffer {
  const body = Buffer.from(payload)
  const length = body.length < 126 ? 0 : body.length < 65_536 ? 2 : 8
  const header = Buffer.alloc(2 + length)
  header[0] = (fin ? 0x80 : 0) | opcode
  header[1] = length === 0 ? body.length : length === 2 ? 126 : 127
  if (length === 2) header.writeUInt16BE(body.length, 2)
  if (length === 8) header.writeBigUInt64BE(BigInt(body.length), 2)
  return Buffer.concat([header, body])
}

class Peer {
  buffer = Buffer.alloc(0)
  upgraded = false
  frames: Frame[] = []
  waiting: (() => void) | undefined
  ended = false
  pending: Buffer[] = []

  constructor(
    readonly socket: Socket<undefined>,
    readonly openedAt = Date.now(),
  ) {}

  send(bytes: Buffer | string) {
    this.pending.push(Buffer.from(bytes))
    this.drain()
  }

  drain() {
    while (this.pending.length > 0) {
      const next = this.pending[0]!
      const written = this.socket.write(next)
      if (written < next.length) {
        this.pending[0] = next.subarray(Math.max(written, 0))
        return
      }
      this.pending.shift()
    }
  }

  receive(bytes: Buffer) {
    this.buffer = Buffer.concat([this.buffer, bytes])
    while (this.upgraded && this.buffer.length >= 2) {
      const first = this.buffer[0]!
      const second = this.buffer[1]!
      let length = second & 0x7f
      let offset = 2
      if (length === 126) {
        if (this.buffer.length < 4) break
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) break
        length = Number(this.buffer.readBigUInt64BE(2))
        offset = 10
      }
      if ((second & 0x80) === 0) fail('the device sent an unmasked frame')
      if (this.buffer.length < offset + 4 + length) break
      const mask = this.buffer.subarray(offset, offset + 4)
      const payload = Buffer.from(this.buffer.subarray(offset + 4, offset + 4 + length))
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!
      this.buffer = this.buffer.subarray(offset + 4 + length)
      this.frames.push({ fin: (first & 0x80) !== 0, opcode: first & 0x0f, payload })
    }
    this.waiting?.()
  }

  /** Waits until `ready` gives something, or fails after `ms`. */
  async until<T>(ready: () => T | undefined, what: string, ms = 5_000): Promise<T> {
    const deadline = Date.now() + ms
    for (;;) {
      const value = ready()
      if (value !== undefined) return value
      if (Date.now() > deadline) fail(`timed out waiting for ${what}`)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 100)
        this.waiting = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    }
  }

  next(opcode: number, what: string, ms?: number): Promise<Frame> {
    return this.until(
      () => {
        const index = this.frames.findIndex((f) => f.opcode === opcode)
        return index < 0 ? undefined : this.frames.splice(index, 1)[0]
      },
      what,
      ms,
    )
  }

  async upgrade() {
    const head = await this.until(() => {
      const end = this.buffer.indexOf('\r\n\r\n')
      if (end < 0) return undefined
      const text = this.buffer.subarray(0, end).toString()
      this.buffer = this.buffer.subarray(end + 4)
      return text
    }, 'the upgrade request')
    const key = /^sec-websocket-key: *(.+)$/im.exec(head)?.[1]?.trim()
    expect(head.startsWith('GET /device HTTP/1.1') && key !== undefined, 'an upgrade request for /device')
    const accept = new Bun.CryptoHasher('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    this.upgraded = true
    this.send(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    this.receive(Buffer.alloc(0))
  }

  async hello(): Promise<Record<string, any>> {
    const message = JSON.parse((await this.next(TEXT, 'Device.hello')).payload.toString())
    expect(message.method === 'Device.hello', 'Device.hello is the first message')
    return message.params
  }

  async closed(ms?: number): Promise<number> {
    const { payload } = await this.next(CLOSE, 'a close frame', ms)
    return payload.length >= 2 ? payload.readUInt16BE(0) : 1005
  }

  gone(ms = 5_000) {
    return this.until(() => (this.ended ? true : undefined), 'the device to close the connection', ms)
  }
}

const peers = new Map<Socket<undefined>, Peer>()
const accepted: Peer[] = []
let arrived: (() => void) | undefined

Bun.listen<undefined>({
  hostname: '127.0.0.1',
  port,
  socket: {
    open(socket) {
      const peer = new Peer(socket)
      peers.set(socket, peer)
      accepted.push(peer)
      arrived?.()
    },
    data(socket, data) {
      peers.get(socket)?.receive(data)
    },
    drain(socket) {
      peers.get(socket)?.drain()
    },
    close(socket) {
      const peer = peers.get(socket)
      if (peer) {
        peer.ended = true
        peer.waiting?.()
      }
    },
    end(socket) {
      const peer = peers.get(socket)
      if (peer) {
        peer.ended = true
        peer.waiting?.()
      }
      socket.end()
    },
    error() {},
  },
})

let previousEnd = 0

/** The device's next connection; after the first, checks that it waited about 2 s. */
async function connection(): Promise<Peer> {
  const deadline = Date.now() + 120_000
  while (accepted.length === 0) {
    if (Date.now() > deadline) fail('the device did not connect')
    await new Promise<void>((resolve) => {
      arrived = resolve
      setTimeout(resolve, 100)
    })
  }
  const peer = accepted.shift()!
  if (previousEnd > 0) {
    const waited = peer.openedAt - previousEnd
    expect(waited > 1_500 && waited < 3_500, `it reconnected after ${waited} ms`)
    expect(accepted.length === 0, 'one connection at a time')
  }
  return peer
}

async function over(peer: Peer) {
  await peer.gone()
  previousEnd = Date.now()
}

print(`listening on ${port}`)

// 1: fragments, pings with payloads both ways, a long message, the hub's close code.
let peer = await connection()
await peer.upgrade()
const hello = await peer.hello()
print(`hello ${JSON.stringify(hello)}`)
expect(hello.identity.platform === 'android' && typeof hello.identity.avdName === 'string', 'an emulator with its AVD name')
const acknowledgement = await peer.next(PING, 'the acknowledgement ping')
expect(/^\d+$/.test(acknowledgement.payload.toString()), `the device's ping carries a byte count (${acknowledgement.payload})`)
peer.send(frame(PONG, acknowledgement.payload))

const request = JSON.stringify({ id: 1, method: 'Device.state' })
peer.send(frame(TEXT, request.slice(0, 5), false))
peer.send(frame(PING, 'inside a message'))
peer.send(frame(CONTINUATION, request.slice(5, 9), false))
peer.send(frame(CONTINUATION, '', false))
peer.send(frame(CONTINUATION, request.slice(9)))
const pong = await peer.next(PONG, 'a pong')
expect(pong.payload.toString() === 'inside a message', 'a ping between fragments was answered with its payload')
const reply = JSON.parse((await peer.next(TEXT, 'the reply')).payload.toString())
expect(reply.id === 1 && reply.result !== undefined, `a request in four fragments was answered: ${JSON.stringify(reply.result)}`)

// 200 KiB takes the 64-bit length.
peer.send(frame(TEXT, JSON.stringify({ id: 2, method: 'Nobody.home', params: { padding: 'x'.repeat(200_000) } })))
const long = JSON.parse((await peer.next(TEXT, 'the reply to a long message')).payload.toString())
expect(long.id === 2 && long.error?.code === 'TargetUnavailable', 'a 200 KiB message arrived')

const code = Buffer.alloc(2)
code.writeUInt16BE(4001)
peer.send(frame(CLOSE, Buffer.concat([code, Buffer.from('version mismatch')])))
const echoed = await peer.closed()
expect(echoed === 4001, `the close was answered with its code (${echoed})`)
peer.socket.end()
await over(peer)

// 2: a frame over 16 MiB, refused from its header.
peer = await connection()
await peer.upgrade()
const second = await peer.hello()
expect(second.processId === hello.processId && second.connectionId !== hello.connectionId, 'the same process on a new connectionId')
const huge = Buffer.alloc(10)
huge[0] = 0x82
huge[1] = 127
huge.writeBigUInt64BE(BigInt(16 * 1024 * 1024 + 1), 2)
peer.send(huge)
const tooBig = await peer.closed()
expect(tooBig === 1009, `a frame over 16 MiB was closed with ${tooBig}`)
await over(peer)

// 3: a reserved bit.
peer = await connection()
await peer.upgrade()
await peer.hello()
peer.send(Buffer.from([0xc1, 0x00]))
const malformed = await peer.closed()
expect(malformed === 1002, `a reserved bit was closed with ${malformed}`)
await over(peer)

// 4: the upgrade is never answered.
peer = await connection()
await peer.gone(8_000)
const held = Date.now() - peer.openedAt
expect(held > 4_000 && held < 7_000, `an unanswered upgrade was given up after ${held} ms`)
previousEnd = Date.now()

// 5: the connection drops without a close frame.
peer = await connection()
await peer.upgrade()
await peer.hello()
peer.socket.end()
await over(peer)

// 6: it still works.
peer = await connection()
await peer.upgrade()
const last = await peer.hello()
expect(last.processId === hello.processId, 'still the same process')
peer.send(frame(TEXT, JSON.stringify({ id: 3, method: 'Device.state' })))
expect(JSON.parse((await peer.next(TEXT, 'the last reply')).payload.toString()).id === 3, 'and it answers')

// 7: its ping is never answered (§5.1): the device sends no second one and gives the socket up after 6 s.
const silentFrom = Date.now()
const silent = await peer.closed(10_000)
const lasted = Date.now() - silentFrom
const pinged = peer.frames.filter((f) => f.opcode === PING).length
expect(silent === 4002, `unanswered pings ended in a close with ${silent}`)
expect(lasted > 4_000 && lasted < 7_000 && pinged === 1, `after ${pinged} ping, ${lasted} ms after the last reply`)
await over(peer)
peer = await connection()
await peer.upgrade()
expect((await peer.hello()).processId === hello.processId, 'and it reconnected')
print('all socket checks passed')
process.exit(0)

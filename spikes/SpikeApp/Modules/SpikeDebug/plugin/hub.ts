// Spike hub: accepts device sockets, drives a fixed test sequence, and logs every result as JSON lines.
import { appendFileSync } from 'node:fs'
import type { ServerWebSocket } from 'bun'

export interface HubOptions {
  port?: number
  logFile?: string
}

type Device = {
  hubId: number
  // The adb serial whose reversed port this socket arrived on (Android only).
  viaSerial?: string
  openedAt: number
  identity?: unknown
  connectionId?: string
  nextId: number
  timers: ReturnType<typeof setInterval>[]
  pending: Map<number, { method: string; sentAt: number }>
}

const DATA = 2

function envelope(type: number, channel: number, payload: Uint8Array) {
  const bytes = new Uint8Array(5 + payload.length)
  bytes[0] = type
  new DataView(bytes.buffer).setUint32(1, channel)
  bytes.set(payload, 5)
  return bytes
}

function checksum(bytes: Uint8Array) {
  let sum = 0
  for (const byte of bytes) sum = (Math.imul(sum, 31) + byte) >>> 0
  return sum
}

export function startHub({ port = 9230, logFile = 'spike-hub.jsonl' }: HubOptions) {
  let nextHubId = 1
  const devices = new Map<number, Device>()
  const results: Record<string, unknown>[] = []

  function log(event: Record<string, unknown>) {
    const entry = { at: Date.now(), source: 'hub', ...event }
    results.push(entry)
    const line = JSON.stringify(entry)
    console.log(`[spike-hub] ${line.length > 600 ? `${line.slice(0, 600)}…` : line}`)
    appendFileSync(logFile, `${line}\n`)
  }

  function request(socket: ServerWebSocket<Device>, method: string, params: unknown = {}) {
    const device = socket.data
    const id = device.nextId++
    device.pending.set(id, { method, sentAt: Date.now() })
    socket.send(JSON.stringify({ id, method, params }))
  }

  function runSequence(socket: ServerWebSocket<Device>) {
    request(socket, 'ThirdParty.report')
    request(socket, 'HardParty.report')
    request(socket, 'ThirdParty.ping')
    request(socket, 'ThirdParty.echo', { hello: 'third', n: 42 })
    request(socket, 'HardParty.whoami')
    request(socket, 'ThirdParty.callLocal')
    request(socket, 'ThirdParty.callHub')
    request(socket, 'Nope.missing')
    socket.send(JSON.stringify({ method: 'Hub.broadcast', params: { n: 1 } }))
    socket.send(envelope(DATA, 7, new TextEncoder().encode('hello-binary')))
    socket.data.timers.push(setInterval(() => request(socket, 'JsDomain.echo', { seq: socket.data.nextId }), 1500))
    // While JS is blocked for 3 s, native domains should still answer at once.
    setTimeout(() => {
      request(socket, 'JsDomain.block', { ms: 3000 })
      setTimeout(() => {
        request(socket, 'ThirdParty.ping')
        request(socket, 'Device.state')
      }, 300)
    }, 2000)
    socket.data.timers.push(setInterval(() => request(socket, 'Device.state'), 4000))
  }

  const listen = (listenPort: number, viaSerial?: string) => Bun.serve<Device>({
    port: listenPort,
    fetch(req, srv) {
      const url = new URL(req.url)
      if (url.pathname === '/device') {
        const data: Device = { hubId: nextHubId++, viaSerial, openedAt: Date.now(), nextId: 1, timers: [], pending: new Map() }
        if (srv.upgrade(req, { data })) return
        return new Response('upgrade failed', { status: 400 })
      }
      if (url.pathname === '/state') {
        return Response.json({ devices: [...devices.values()].map(({ timers, pending, ...rest }) => rest), results })
      }
      return new Response('not found', { status: 404 })
    },
    websocket: {
      idleTimeout: 0,
      open(socket) {
        devices.set(socket.data.hubId, socket.data)
        log({ event: 'device socket open', hubId: socket.data.hubId })
      },
      message(socket, message) {
        const device = socket.data
        if (typeof message !== 'string') {
          const bytes = new Uint8Array(message)
          const channel = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1)
          const payload = bytes.subarray(5)
          const text = channel === 7 ? new TextDecoder().decode(payload) : undefined
          log({ event: 'binary', hubId: device.hubId, type: bytes[0], channel, size: payload.length, sum: checksum(payload), text })
          return
        }
        const msg = JSON.parse(message)
        if (msg.method === 'Device.hello') {
          device.identity = msg.params.identity
          device.connectionId = msg.params.connectionId
          log({ event: 'hello', hubId: device.hubId, viaSerial: device.viaSerial, ...msg.params })
          runSequence(socket)
          return
        }
        if (msg.method !== undefined && msg.id !== undefined) {
          // A device-originated request (e.g. a module calling the hub).
          log({ event: 'device request', hubId: device.hubId, method: msg.method, params: msg.params })
          if (msg.method === 'Hub.time') socket.send(JSON.stringify({ id: msg.id, result: { now: Date.now(), from: 'hub' } }))
          else socket.send(JSON.stringify({ id: msg.id, error: { message: `hub has no ${msg.method}` } }))
          return
        }
        if (msg.method !== undefined) {
          log({ event: 'device event', hubId: device.hubId, method: msg.method, params: msg.params })
          return
        }
        const pending = device.pending.get(msg.id)
        device.pending.delete(msg.id)
        log({ event: 'reply', hubId: device.hubId, id: msg.id, method: pending?.method, ms: pending ? Date.now() - pending.sentAt : undefined, result: msg.result, error: msg.error })
      },
      close(socket, code, reason) {
        socket.data.timers.forEach(clearInterval)
        devices.delete(socket.data.hubId)
        log({ event: 'device socket close', hubId: socket.data.hubId, code, reason, openForMs: Date.now() - socket.data.openedAt })
      },
    },
  })
  const server = listen(port)
  // Never keep a one-shot build alive.
  server.unref()
  log({ event: 'hub listening', port: server.port, pid: process.pid })
  const extra = new Map<string, number>()
  return {
    port: server.port,
    /** A host port reserved for one adb serial, so the hub knows which device a socket came from. */
    portFor(serial: string) {
      const existing = extra.get(serial)
      if (existing !== undefined) return existing
      const next = (server.port ?? port) + 1 + extra.size
      const tagged = listen(next, serial)
      tagged.unref()
      extra.set(serial, next)
      log({ event: 'serial port', serial, port: next })
      return next
    },
  }
}

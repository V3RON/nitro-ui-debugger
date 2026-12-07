// A tool for the device check (see README.md).
//
//   bun device-check.ts watch              prints every message the hub pushes, until killed
//   bun device-check.ts check [blobBytes…] round trips against the `DeviceCheck` JS domain; exits 1 on
//                                          the first failure. No sizes: no blob step.
import { createLink, SystemClock, type LinkChannel, type Logger } from 'nitro-ui-debugger-link'
import { BunClientTransport } from 'nitro-ui-debugger-link/bun'

import { checksum, pattern } from './pattern'

type Json = Record<string, any>

const port = Number(process.env.HUB_PORT ?? 9230)
const [mode = 'check', ...rest] = process.argv.slice(2)

const logger: Logger = {
  debug() {},
  info() {},
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
  child: () => logger,
}

const stamp = () => new Date().toISOString()
const print = (text: string) => console.log(`${stamp()} ${text}`)

const link = createLink(await BunClientTransport.connect(`ws://localhost:${port}/tool`), {
  end: 'worker',
  clock: new SystemClock(),
  logger,
})

const events: Json[] = []
const replies = new Map<number, (reply: { message: Json; channels: LinkChannel[] }) => void>()
const listeners = new Set<(message: Json) => void>()

link.onData((text) => {
  const message = JSON.parse(text) as Json
  // Channels have to be accepted inside this handler.
  const channels = ((message.channels ?? []) as string[]).map((id) => link.acceptChannel(id))
  if (message.id !== undefined && message.method === undefined) {
    replies.get(message.id)?.({ message, channels })
    return
  }
  events.push(message)
  if (mode === 'watch') print(`<- ${text}`)
  for (const listener of listeners) listener(message)
})
let done = false
link.onClose(() => {
  if (done) return
  print('the hub closed the connection')
  process.exit(1)
})

let nextId = 1
function request(method: string, params?: unknown, device?: string) {
  const id = nextId++
  void link.write(JSON.stringify({ id, method, params, device }))
  return new Promise<{ message: Json; channels: LinkChannel[] }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no reply to ${method}`)), 20_000)
    replies.set(id, (reply) => {
      clearTimeout(timer)
      replies.delete(id)
      resolve(reply)
    })
  })
}

async function result(method: string, params?: unknown, device?: string): Promise<Json> {
  const started = performance.now()
  const { message } = await request(method, params, device)
  print(`${method} -> ${JSON.stringify(message.error ?? message.result)} (${(performance.now() - started).toFixed(1)} ms)`)
  if (message.error) throw new Error(`${method} failed`)
  return message.result as Json
}

function event(match: (message: Json) => boolean, what: string): Promise<Json> {
  const found = events.find(match)
  if (found) return Promise.resolve(found)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), 10_000)
    const listener = (message: Json) => {
      if (!match(message)) return
      clearTimeout(timer)
      listeners.delete(listener)
      resolve(message)
    }
    listeners.add(listener)
  })
}

function expect(condition: boolean, what: string): void {
  if (!condition) throw new Error(`check failed: ${what}`)
  print(`ok: ${what}`)
}

async function devices(): Promise<Json[]> {
  const { message } = await request('Hub.listDevices')
  const list = Array.isArray(message.result) ? message.result : message.result.devices
  return list.filter((device: Json) => device.connected)
}

async function readAll(channel: LinkChannel): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  const reader = channel.readable.getReader()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  // Both directions have to end for either side to free the channel's slot.
  await channel.writable.close()
  return Buffer.concat(chunks)
}

if (mode === 'watch') {
  print(`watching; devices: ${JSON.stringify(await devices())}`)
} else {
  const found = await devices()
  expect(found.length === 1, `one connected device (${found.length})`)
  const info = found[0]!
  print(`device: ${JSON.stringify(info)}`)
  const device = info.deviceKey as string
  expect(info.platform === 'ios' && info.simulatorUdid !== undefined, 'an iOS simulator with its UDID')

  const state = await result('Device.state', undefined, device)
  const echo = await result('DeviceCheck.echo', { text: 'żółć 🚀', n: 1 }, device)
  expect(echo.echo.text === 'żółć 🚀' && echo.generation === state.generation, 'a JS domain round trip')

  await result('DeviceCheck.enable', undefined, device)
  await event((m) => m.method === 'DeviceCheck.enabledChanged' && m.params.enabled === true, 'enabledChanged')
  expect((await result('DeviceCheck.echo', {}, device)).enabled === true, 'enable reached the JS listener')
  await result('DeviceCheck.disable', undefined, device)
  expect((await result('DeviceCheck.echo', {}, device)).enabled === false, 'disable reached the JS listener')

  for (const size of rest.map(Number)) {
    const started = performance.now()
    const { message, channels } = await request('DeviceCheck.blob', { size }, device)
    if (message.error) throw new Error(`DeviceCheck.blob failed: ${message.error.message}`)
    expect(channels.length === 1 && message.result.body.channel === 0, `blob ${size}: one channel in the reply`)
    const bytes = await readAll(channels[0]!)
    const ms = performance.now() - started
    print(`blob ${size}: ${bytes.length} bytes in ${ms.toFixed(0)} ms, checksum ${checksum(bytes)}`)
    expect(
      bytes.length === size && checksum(bytes) === message.result.checksum && checksum(bytes) === checksum(pattern(size)),
      `blob ${size}: the bytes arrived intact`,
    )
  }
  print('all checks passed')
  done = true
  link.close()
  process.exit(0)
}

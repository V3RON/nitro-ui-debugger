// Handshake, origins, limits, duplicate keys, heartbeat, slow peers, and the hub's own lifecycle.
import { describe, expect, it } from 'bun:test'
import { HEARTBEAT_INTERVAL_MS, HEARTBEAT_MAX_MISSED_PONGS } from 'nitro-ui-debugger-protocol'
import { deviceKey } from 'nitro-ui-debugger-protocol/device-key'

import { startHub } from '../hub'
import {
  cleanup,
  Client,
  connectDevice,
  connectTool,
  FakeClock,
  helloMessage,
  hubFixture,
  listDevices,
  RawSocket,
  RecordingLogger,
  until,
  type Json,
} from './harness'

const KEY = deviceKey('ios', 'stable-1', 'com.example.app')

/** Opens a socket, sends `first`, and returns the close code. */
function closeCode(url: string, ...frames: (string | Uint8Array<ArrayBuffer>)[]): Promise<number> {
  const socket = new WebSocket(url)
  return new Promise((resolve) => {
    socket.onopen = () => frames.forEach((frame) => socket.send(frame))
    socket.onclose = (event) => resolve(event.code)
  })
}

describe('handshake', () => {
  it('closes with 4001 on a version mismatch and logs both versions', async () => {
    const hub = await hubFixture()
    const hello = helloMessage()
    hello.params.protocol = 2
    expect(await closeCode(hub.url('/device'), JSON.stringify(hello))).toBe(4001)
    const link = helloMessage()
    link.params.link = 9
    expect(await closeCode(hub.url('/device'), JSON.stringify(link))).toBe(4001)
    expect(hub.logger.matching(/protocol 2, link 1; the hub speaks protocol 1, link 1/)).toHaveLength(1)
    expect(hub.logger.matching(/protocol 1, link 9/)).toHaveLength(1)
  })

  it('closes with a protocol error on anything else that is not a valid hello', async () => {
    const hub = await hubFixture()
    expect(await closeCode(hub.url('/device'), 'not json')).toBe(1002)
    expect(await closeCode(hub.url('/device'), '{"method":"Log.entry"}')).toBe(1002)
    expect(await closeCode(hub.url('/device'), '{"method":"Device.hello","params":{"protocol":1,"link":1}}')).toBe(1002)
    expect(await listDevices(await connectTool(hub))).toEqual([])
  })

  it('closes with 1009 above 16 MiB', async () => {
    const hub = await hubFixture()
    expect(await closeCode(hub.url('/tool'), new Uint8Array(16 * 1024 * 1024 + 1))).toBe(1009)
    expect(await closeCode(hub.url('/device'), 'x'.repeat(16 * 1024 * 1024 + 1))).toBe(1009)
  })

  it('computes the device key from hello', async () => {
    const hub = await hubFixture()
    expect((await connectDevice(hub)).key).toBe(KEY)
  })
})

describe('origins', () => {
  const upgrade = (port: number, path: string, origin?: string) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': btoa('0123456789abcdef'),
        'Sec-WebSocket-Version': '13',
        ...(origin === undefined ? {} : { Origin: origin }),
      },
    }).then((response) => response.status)

  it.each(['/tool', '/device'])('%s refuses any origin that is not localhost', async (path) => {
    const hub = await hubFixture()
    for (const origin of ['https://example.com', 'http://localhost.example.com', 'http://192.168.1.2:8081', 'null']) {
      expect([origin, await upgrade(hub.port, path, origin)]).toEqual([origin, 403])
    }
    for (const origin of [undefined, 'http://localhost:3000', 'http://127.0.0.1', 'http://[::1]:8080']) {
      expect([origin, await upgrade(hub.port, path, origin)]).toEqual([origin, 101])
    }
    expect(await upgrade(hub.port, '/other')).toBe(404)
  })
})

describe('duplicate keys', () => {
  it('keeps two live devices with one key as the key and #2, over reconnect cycles', async () => {
    const hub = await hubFixture()
    const tool = await connectTool(hub)
    const connect = (processId: string) => connectDevice(hub, { processId, platform: 'ios' })
    let first = await connect('emulator-a')
    let second = await connect('emulator-b')
    expect([first.key, second.key]).toEqual([KEY, `${KEY}#2`])
    const third = await connect('emulator-c')
    expect(third.key).toBe(`${KEY}#3`)
    expect(hub.logger.matching(/same identity/)).toHaveLength(2)

    for (let cycle = 0; cycle < 3; cycle++) {
      await first.link.close()
      await tool.next((m) => m.method === 'Hub.deviceRemoved' && m.device === KEY)
      first = await connect('emulator-a')
      await second.link.close()
      await tool.next((m) => m.method === 'Hub.deviceRemoved' && m.device === `${KEY}#2`)
      second = await connect('emulator-b')
      expect([first.key, second.key, third.key]).toEqual([KEY, `${KEY}#2`, `${KEY}#3`])
    }

    // Both gone, back in the other order: each keeps its own key.
    await first.link.close()
    await second.link.close()
    await until(() => tool.received('Hub.deviceRemoved').length === 8, 'both removals')
    second = await connect('emulator-b')
    first = await connect('emulator-a')
    expect([first.key, second.key]).toEqual([KEY, `${KEY}#2`])

    await third.sync()
    expect([first.closed, second.closed, third.closed]).toEqual([false, false, false])
    expect((await listDevices(tool)).map((d) => d.deviceKey).sort()).toEqual([KEY, `${KEY}#2`, `${KEY}#3`])
  })

  it('gives a returning process a free key when another took its own', async () => {
    const hub = await hubFixture()
    const tool = await connectTool(hub)
    const first = await connectDevice(hub, { processId: 'a' })
    const second = await connectDevice(hub, { processId: 'b' })
    await first.link.close()
    await second.link.close()
    await until(() => tool.received('Hub.deviceRemoved').length === 2, 'both removals')
    const third = await connectDevice(hub, { processId: 'c' })
    await connectDevice(hub, { processId: 'd' })
    await third.link.close()
    await until(() => tool.received('Hub.deviceRemoved').length === 3, 'the third removal')
    // `b` had #2, which `d` holds now.
    expect((await connectDevice(hub, { processId: 'b' })).key).toBe(KEY)
  })

  it('a restarted app replaces an old socket that stopped answering', async () => {
    const clock = new FakeClock()
    const hub = await hubFixture({ clock, heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS })
    const old = await RawSocket.connect(hub.port, '/device')
    old.send(helloMessage({ processId: 'before' }))
    old.answerPings = false
    const tool = await RawSocket.connect(hub.port, '/tool')
    // One interval passes with the ping unanswered: idle, not yet dead.
    clock.advance(HEARTBEAT_INTERVAL_MS)
    await until(() => old.pings === 1 && tool.pings === 1, 'the first ping')
    await Bun.sleep(20)
    clock.advance(HEARTBEAT_INTERVAL_MS)
    await until(() => old.pings === 2, 'the second ping')
    expect(old.closed).toBe(false)

    const watcher = await connectTool(hub)
    const restarted = await Client.connect(hub.url('/device'))
    restarted.send(helloMessage({ processId: 'after' }))
    expect(await watcher.next((m) => m.method === 'Hub.deviceRemoved')).toMatchObject({ device: KEY })
    expect(await watcher.next((m) => m.method === 'Hub.deviceAdded')).toMatchObject({ device: KEY })
    await until(() => old.closed, 'the old socket to close')
    expect((await listDevices(watcher)).map((d) => d.deviceKey)).toEqual([KEY])
  })

  it('a new socket from the same process replaces its old one, but not forever', async () => {
    const hub = await hubFixture()
    const first = await connectDevice(hub, { processId: 'same' })
    const second = await connectDevice(hub, { processId: 'same' })
    expect(second.key).toBe(KEY)
    await until(() => first.closed, 'the first socket to close')
    const third = await connectDevice(hub, { processId: 'same' })
    expect(third.key).toBe(`${KEY}#2`)
    await second.sync()
    expect(second.closed).toBe(false)
    expect(hub.logger.matching(/^warn .*processId same/)).toHaveLength(1)
  })

  it('the same process replaces again once a heartbeat window has passed', async () => {
    const clock = new FakeClock()
    const hub = await hubFixture({ clock, heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS })
    const first = await connectDevice(hub, { processId: 'same' })
    const second = await connectDevice(hub, { processId: 'same' })
    await until(() => first.closed, 'the first socket to close')
    // 6 s: longer than the 2 s a device waits to reconnect, so two apps cannot take turns.
    clock.advance(HEARTBEAT_INTERVAL_MS * HEARTBEAT_MAX_MISSED_PONGS)
    const third = await connectDevice(hub, { processId: 'same' })
    expect(third.key).toBe(KEY)
    await until(() => second.closed, 'the second socket to close')
  })

  /** A process that reconnected twice in a row: `stale` holds the key, `current` is on `#2`. */
  async function reconnectedTwice() {
    const hub = await hubFixture()
    const tool = await connectTool(hub)
    const answer = (client: Client) =>
      (client.onMessage = (m) => {
        if (m.id !== undefined && /\.(enable|disable)$/.test(m.method ?? '')) client.send({ id: m.id, result: {} })
      })
    const connect = async () => {
      const device = await connectDevice(hub, { processId: 'same' })
      answer(device)
      return device
    }
    const first = await connect()
    await tool.call('Log.enable', undefined, { device: KEY })
    const stale = await connect()
    await until(() => first.closed, 'the first socket to close')
    const current = await connect()
    expect(current.key).toBe(`${KEY}#2`)
    // A tool that saw the device under its new key enables there.
    await tool.call('Vendor.enable', undefined, { device: current.key })
    return { hub, tool, stale, current, connect }
  }
  const enabled = (device: Client) => device.all.filter((m) => m.method?.endsWith('.enable')).map((m) => m.method)
  const keys = async (tool: Client) => (await listDevices(tool)).map((d) => d.deviceKey)

  it('moves the same process back to its key, with its subscriptions, once the stale socket goes', async () => {
    const { tool, stale, current } = await reconnectedTwice()
    const seen = tool.all.length
    await stale.link.close()
    await current.next((m) => m.method === 'Log.enable')
    await current.sync()
    await tool.sync()

    expect(enabled(current)).toEqual(['Vendor.enable', 'Log.enable'])
    expect(
      tool.all.slice(seen).flatMap((m) => (m.method?.startsWith('Hub.device') ? [[m.method, m.device]] : [])),
    ).toEqual([
      ['Hub.deviceRemoved', KEY],
      ['Hub.deviceRemoved', `${KEY}#2`],
      ['Hub.deviceAdded', KEY],
    ])
    expect(await keys(tool)).toEqual([KEY])

    for (const method of ['Log.entry', 'Vendor.changed']) current.send({ method, params: {} })
    await current.sync()
    await tool.sync()
    expect(['Log.entry', 'Vendor.changed'].map((method) => tool.received(method)[0]?.device)).toEqual([KEY, KEY])
  })

  it('follows a moved key for a late disable', async () => {
    const { tool, stale, current } = await reconnectedTwice()
    await stale.link.close()
    await current.next((m) => m.method === 'Log.enable')
    // The tool enabled Vendor on `#2`, which is gone now; its disable still reaches the device.
    expect((await tool.call('Vendor.disable', undefined, { device: `${KEY}#2` })).result).toEqual({})
    await current.next((m) => m.method === 'Vendor.disable')
  })

  it('keeps the key when the newer socket goes first, and does not remember the #2', async () => {
    const { tool, stale, current, connect } = await reconnectedTwice()
    await current.link.close()
    await stale.next((m) => m.method === 'Vendor.enable')
    expect(await keys(tool)).toEqual([KEY])
    await stale.link.close()
    await until(() => tool.received('Hub.deviceRemoved').some((m, i) => i > 1 && m.device === KEY), 'the removal')

    const again = await connect()
    expect(again.key).toBe(KEY)
    await again.sync()
    expect(enabled(again)).toEqual(['Log.enable', 'Vendor.enable'])
  })

  it('remembers a bounded number of processes', async () => {
    const hub = await hubFixture({ maxRememberedProcesses: 2 })
    const tool = await connectTool(hub)
    let removed = 0
    const leave = async (device: Client) => {
      await device.link.close()
      removed += 1
      await until(() => tool.received('Hub.deviceRemoved').length === removed, 'the removal')
    }
    const a = await connectDevice(hub, { processId: 'a' })
    const b = await connectDevice(hub, { processId: 'b' })
    expect(b.key).toBe(`${KEY}#2`)
    await leave(b)
    await leave(a)
    // Remembered: `b` gets #2 back although the key itself is free.
    const back = await connectDevice(hub, { processId: 'b' })
    expect(back.key).toBe(`${KEY}#2`)
    await leave(back)

    // Two newer processes push `b` out.
    for (const processId of ['c', 'd']) await leave(await connectDevice(hub, { processId }))
    expect((await connectDevice(hub, { processId: 'b' })).key).toBe(KEY)
  })
})

describe('heartbeat', () => {
  it('closes a device after 3 missed pongs, and only that one', async () => {
    const clock = new FakeClock()
    const hub = await hubFixture({ clock, heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS })
    const dead = await RawSocket.connect(hub.port, '/device')
    dead.send(helloMessage())
    dead.answerPings = false
    const alive = await RawSocket.connect(hub.port, '/device')
    alive.send(helloMessage({ stableId: 'stable-2' }))

    for (let tick = 1; tick <= 3; tick++) {
      clock.advance(HEARTBEAT_INTERVAL_MS)
      await until(() => dead.pings === tick && alive.pings === tick, `ping ${tick}`)
      await Bun.sleep(20)
      expect(dead.closed).toBe(false)
    }
    clock.advance(HEARTBEAT_INTERVAL_MS)
    await until(() => dead.closed, 'the dead device to be closed')
    await until(() => alive.pings === 4, 'the live device to be pinged again')
    expect(alive.closed).toBe(false)
    expect(hub.logger.matching(/missed 3 pongs/)).toHaveLength(1)
    const tool = await connectTool(hub)
    expect(await listDevices(tool)).toHaveLength(1)
  })
})

describe('slow tools', () => {
  it('drops past the queue bound with a log line, and tells a waiting request', async () => {
    const hub = await hubFixture({ maxQueuedJsonBytes: 8_000 })
    const device = await connectDevice(hub)
    device.onMessage = (m) => {
      if (m.method === 'Log.enable') device.send({ id: m.id, result: {} })
    }
    const slow = await RawSocket.connect(hub.port, '/tool')
    slow.send({ id: 1, method: 'Log.enable', device: device.key })
    await until(() => slow.texts.some((m) => m.id === 1), 'the enable reply')
    // No pong, so nothing is ever acknowledged.
    slow.answerPings = false

    for (let n = 0; n < 100; n++) {
      device.send({ method: 'Log.entry', params: { level: 'log', message: `${n}`.padEnd(500, '.'), timestamp: n } })
    }
    await device.sync()
    slow.send({ id: 2, method: 'Hub.time' })
    await until(() => slow.texts.some((m) => m.id === 2), 'the error-sized reply, which has reserved room')
    const entries = slow.texts.filter((m: Json) => m.method === 'Log.entry').length
    expect(entries).toBeGreaterThan(0)
    expect(entries).toBeLessThan(20)
    expect(hub.logger.matching(/reading too slowly/)).toHaveLength(1)

    slow.send({ id: 3, method: 'Vendor.big', device: device.key })
    const request = await device.next((m) => m.method === 'Vendor.big')
    device.send({ id: request.id, result: 'x'.repeat(20_000) })
    await until(() => slow.texts.some((m) => m.id === 3), 'the reply to be refused')
    expect(slow.texts.find((m) => m.id === 3)!.error.code).toBe('Internal')
  })
})

describe('lifecycle', () => {
  it('retries a taken port every 2 s and logs it', async () => {
    const taken = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('busy') })
    cleanup(() => taken.stop(true))
    const port = taken.port as number
    const clock = new FakeClock()
    const logger = new RecordingLogger()
    const hub = startHub({ port, hostname: '127.0.0.1', logger, clock })
    cleanup(() => hub.stop())
    expect(hub.port).toBeUndefined()
    clock.advance(2_000)
    expect(hub.port).toBeUndefined()
    expect(logger.matching(/^warn cannot listen/)).toHaveLength(1)
    await taken.stop(true)
    clock.advance(2_000)
    expect(await hub.ready).toBe(port)
  })

  it('advertises while it runs', async () => {
    const events: string[] = []
    const hub = await hubFixture({
      serviceName: 'example',
      advertiser: (name, port) => {
        events.push(`start ${name} ${port}`)
        return { stop: () => void events.push('stop') }
      },
    })
    await hub.hub.stop()
    expect(events).toEqual([`start example ${hub.port}`, 'stop'])
  })

  it('closes its sockets when stopped', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    await hub.hub.stop()
    await until(() => device.closed, 'the device to see the close')
  })

  it('does not keep a process alive, even with a device connected', async () => {
    // The script ends once a line arrives on stdin, with the hub still running.
    const script = `
      import { startHub } from ${JSON.stringify(`${import.meta.dir}/../hub.ts`)}
      const hub = startHub({ port: 0, hostname: '127.0.0.1', logger: { debug() {}, info() {}, warn() {}, error() {}, child() {} } })
      console.log(await hub.ready)
      for await (const _line of console) break
    `
    const child = Bun.spawn([process.execPath, '-e', script], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
    const timer = setTimeout(() => child.kill(), 5_000)
    cleanup(() => child.kill())
    const { value } = await child.stdout.getReader().read()
    const port = Number(new TextDecoder().decode(value))
    const device = await RawSocket.connect(port, '/device')
    device.send(helloMessage())
    await Bun.sleep(100)
    expect(device.closed).toBe(false)
    child.stdin.write('done\n')
    await child.stdin.flush()
    expect(await child.exited).toBe(0)
    clearTimeout(timer)
  })
})

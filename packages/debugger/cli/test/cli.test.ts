// The CLI against a real hub with fake devices: in this process through `run`, and as a process of its own.
import { describe, expect, it } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { cleanup, hubFixture, until, type HubFixture } from '../../plugin/test/harness'
import { run, type Io } from '../run'
import { fakeDevice } from './fake-device'

const bin = join(import.meta.dir, '../index.ts')

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'cli-test-'))
  cleanup(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

type Outcome = { code: number; stdout: string; stderr: string }

/** One command in this process. `tty` stands for a terminal on stdout. */
function cli(fixture: HubFixture | undefined, argv: string[], { tty = false } = {}) {
  const out: string[] = []
  const err: string[] = []
  let interrupt = () => {}
  const io: Io = {
    out: async (line) => void out.push(line),
    err: (line) => void err.push(line),
    isTTY: tty,
    interrupted: () => new Promise((resolve) => (interrupt = resolve)),
  }
  const url = fixture ? ['--url', fixture.url('/tool')] : []
  const code = run([...argv, ...url], io)
  const done: Promise<Outcome> = code.then((code) => ({ code, stdout: out.join('\n'), stderr: err.join('\n') }))
  return { out, err, done, interrupt: () => interrupt() }
}

const output = (fixture: HubFixture | undefined, argv: string[], options?: { tty?: boolean }) =>
  cli(fixture, argv, options).done

/** The command as a process, which is how users run it. */
function spawn(argv: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, bin, ...argv], {
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  cleanup(() => child.kill(9))
  const seen = { stdout: '', stderr: '' }
  const collect = async (stream: ReadableStream<Uint8Array>, into: 'stdout' | 'stderr') => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) seen[into] += decoder.decode(chunk, { stream: true })
  }
  const read = Promise.all([collect(child.stdout, 'stdout'), collect(child.stderr, 'stderr')])
  const done: Promise<Outcome> = Promise.all([child.exited, read]).then(([code]) => ({ code, ...seen }))
  return { child, seen, done }
}

const PHONE = {
  name: 'Phone',
  stableId: 'phone',
  simulatorUdid: 'AAAAAAAA-0000-4000-8000-000000000001',
  domains: [
    { name: 'Zeta', version: 2 },
    { name: 'Sample', version: 1 },
  ],
}
const TABLET = { name: 'Tablet', stableId: 'tablet', platform: 'android' as const, avdName: 'Pixel_8' }

describe('devices and domains', () => {
  it('lists nothing as an empty array, or as words on a terminal', async () => {
    const fixture = await hubFixture()
    expect(await output(fixture, ['devices'])).toEqual({ code: 0, stdout: '[]', stderr: '' })
    expect(await output(fixture, ['domains'])).toEqual({ code: 0, stdout: '[]', stderr: '' })
    expect((await output(fixture, ['devices'], { tty: true })).stdout).toBe('no devices connected')
  })

  it('prints one JSON value with a fixed shape when stdout is not a terminal, or with --json', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE)
    const tablet = await fakeDevice(fixture, TABLET)
    const { stdout } = await output(fixture, ['devices'])
    expect(stdout).not.toContain('\n')
    const common = { appId: 'com.example.app', model: 'iPhone', osVersion: '27.0' }
    expect(JSON.parse(stdout)).toEqual([
      {
        ...common,
        deviceKey: phone.key,
        name: 'Phone',
        platform: 'ios',
        simulatorUdid: PHONE.simulatorUdid,
        domains: [
          { name: 'Sample', version: 1 },
          { name: 'Zeta', version: 2 },
        ],
      },
      { ...common, deviceKey: tablet.key, name: 'Tablet', platform: 'android', avdName: 'Pixel_8', domains: [] },
    ])
    // The order of the keys is part of the shape.
    expect(Object.keys(JSON.parse(stdout)[0])).toEqual(
      'deviceKey name platform appId model osVersion simulatorUdid domains'.split(' '),
    )
    expect((await output(fixture, ['devices', '--json'], { tty: true })).stdout).toBe(stdout)
  })

  it('prints devices and domains for people', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, { ...PHONE, name: 'Phone\u001b[31m' })
    const tablet = await fakeDevice(fixture, TABLET)
    const devices = await output(fixture, ['devices'], { tty: true })
    expect(devices.stdout).toBe(
      [
        `${phone.key}  Phone?[31m`,
        '  ios 27.0, iPhone, com.example.app',
        `  simulator ${PHONE.simulatorUdid}`,
        '  domains: Sample, Zeta',
        `${tablet.key}  Tablet`,
        '  android 27.0, iPhone, com.example.app',
        '  avd Pixel_8',
        '  domains: none',
      ].join('\n'),
    )
    const domains = await output(fixture, ['domains'], { tty: true })
    expect(domains.stdout).toBe(
      [`${phone.key}  Phone?[31m`, '  Sample 1', '  Zeta 2', `${tablet.key}  Tablet`, '  no domains'].join('\n'),
    )
  })

  it('lists the domains of one device or of all of them', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE)
    const tablet = await fakeDevice(fixture, TABLET)
    expect(JSON.parse((await output(fixture, ['domains', '--device', 'Pixel_8'])).stdout)).toEqual([
      { deviceKey: tablet.key, name: 'Tablet', domains: [] },
    ])
    const all = JSON.parse((await output(fixture, ['domains'])).stdout)
    expect(all.map((device: { deviceKey: string }) => device.deviceKey)).toEqual([phone.key, tablet.key])
  })
})

describe('device choice', () => {
  const who = { 'Sample.who': () => ({ result: 'phone' }) }
  const other = { 'Sample.who': () => ({ result: 'tablet' }) }

  it('fails with exit code 2 when there is no device', async () => {
    const fixture = await hubFixture()
    expect(await output(fixture, ['call', 'Sample.who'])).toEqual({ code: 2, stdout: '', stderr: 'no devices connected' })
    expect((await output(fixture, ['watch', 'Sample'])).code).toBe(2)
    expect((await output(fixture, ['domains', '--device', 'abc'])).code).toBe(2)
  })

  it('needs no --device with one device', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, PHONE, who)
    expect(await output(fixture, ['call', 'Sample.who'])).toEqual({ code: 0, stdout: '"phone"', stderr: '' })
  })

  it('lists the devices and exits 2 when there are several and no --device', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE, who)
    const tablet = await fakeDevice(fixture, TABLET, other)
    const { code, stdout, stderr } = await output(fixture, ['call', 'Sample.who'])
    expect({ code, stdout }).toEqual({ code: 2, stdout: '' })
    expect(stderr).toBe(
      [
        '2 devices are connected; pick one with --device:',
        `  ${phone.key}  Phone (ios, simulator ${PHONE.simulatorUdid})  com.example.app`,
        `  ${tablet.key}  Tablet (android, avd Pixel_8)  com.example.app`,
      ].join('\n'),
    )
    expect(phone.asked).toEqual([])
  })

  it('takes a key, a prefix of one, a simulator UDID or an AVD name', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE, who)
    const tablet = await fakeDevice(fixture, TABLET, other)
    const chosen = async (device: string) =>
      (await output(fixture, ['call', 'Sample.who', '--device', device])).stdout
    expect(await chosen(phone.key)).toBe('"phone"')
    expect(await chosen(tablet.key.slice(0, 8))).toBe('"tablet"')
    expect(await chosen(PHONE.simulatorUdid)).toBe('"phone"')
    expect(await chosen(PHONE.simulatorUdid.toLowerCase())).toBe('"phone"')
    expect(await chosen('Pixel_8')).toBe('"tablet"')
  })

  it('fails with exit code 2 on a --device that matches none or several', async () => {
    const fixture = await hubFixture()
    const first = await fakeDevice(fixture, TABLET, other)
    // A second running copy of the AVD: the same identity, so the key gets `#2`.
    const second = await fakeDevice(fixture, TABLET, who)
    expect(second.key).toBe(`${first.key}#2`)

    const none = await output(fixture, ['call', 'Sample.who', '--device', 'Pixel_9'])
    expect(none.code).toBe(2)
    expect(none.stderr).toStartWith('no device matches --device Pixel_9; connected:\n')

    for (const ambiguous of ['Pixel_8', first.key.slice(0, 8)]) {
      const several = await output(fixture, ['call', 'Sample.who', '--device', ambiguous])
      expect(several.code).toBe(2)
      expect(several.stderr).toStartWith(`--device ${ambiguous} matches 2 devices:\n`)
    }
    // A whole key wins over the start of one.
    expect((await output(fixture, ['call', 'Sample.who', '--device', first.key])).stdout).toBe('"tablet"')
    expect((await output(fixture, ['call', 'Sample.who', '--device', second.key])).stdout).toBe('"phone"')
  })
})

describe('call', () => {
  it('enables the domain, sends the params and prints the result', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE, { 'Sample.echo': (params) => ({ result: { echo: params } }) })
    const params = { n: 1, text: 'quote " zażółć 🙂', list: [null, true] }
    const json = await output(fixture, ['call', 'Sample.echo', JSON.stringify(params)])
    expect(json).toEqual({ code: 0, stdout: JSON.stringify({ echo: params }), stderr: '' })
    expect(phone.asked.slice(0, 2)).toEqual(['Sample.enable', 'Sample.echo'])
    // The hub disables what a tool enabled when it disconnects.
    await until(() => phone.asked.includes('Sample.disable'), 'the disable')

    const human = await output(fixture, ['call', 'Sample.echo', '[1]'], { tty: true })
    expect(human.stdout).toBe('{\n  "echo": [\n    1\n  ]\n}')
  })

  it('enables nothing for Hub, Device, and for enable itself', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE, { 'Device.state': () => ({ result: { ok: true } }) })
    expect((await output(fixture, ['call', 'Hub.time'])).stdout).toMatch(/^\{"now":\d+\}$/)
    expect((await output(fixture, ['call', 'Device.state'])).stdout).toBe('{"ok":true}')
    expect(phone.asked).toEqual(['Device.state'])
    expect((await output(fixture, ['call', 'Sample.enable'])).stdout).toBe('{}')
    expect(phone.asked.slice(0, 2)).toEqual(['Device.state', 'Sample.enable'])
  })

  it('prints a protocol error as `code: message` and exits 4', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, PHONE, {
      'Sample.set': () => ({ error: { code: 'InvalidParams', message: 'pass a known sku' } }),
    })
    expect(await output(fixture, ['call', 'Sample.set'])).toEqual({
      code: 4,
      stdout: '',
      stderr: 'InvalidParams: pass a known sku',
    })
    expect(await output(fixture, ['call', 'Sample.nope'])).toMatchObject({
      code: 4,
      stderr: 'MethodNotFound: no method Sample.nope',
    })
    expect(await output(fixture, ['call', 'Hub.nope'])).toMatchObject({
      code: 4,
      stderr: 'MethodNotFound: the hub has no Hub.nope',
    })
  })

  it('exits 5 when no reply comes within --timeout, or the hub gives up', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, PHONE, {
      'Sample.silent': () => undefined,
      'Sample.slow': () => ({ error: { code: 'Timeout', message: 'Sample.slow got no reply in 10000 ms' } }),
    })
    const started = Date.now()
    expect(await output(fixture, ['call', 'Sample.silent', '--timeout', '0.3'])).toEqual({
      code: 5,
      stdout: '',
      stderr: 'Timeout: no reply to Sample.silent in 0.3 s',
    })
    expect(Date.now() - started).toBeLessThan(3000)
    expect(await output(fixture, ['call', 'Sample.slow'])).toMatchObject({
      code: 5,
      stderr: 'Timeout: Sample.slow got no reply in 10000 ms',
    })
  })

  it('saves each blob to a file in --out and names it in the result', async () => {
    const fixture = await hubFixture()
    const large = Uint8Array.from({ length: 6 * 1024 * 1024 }, (_, i) => (i ^ (i >>> 8) ^ (i >>> 16)) & 0xff)
    const small = new TextEncoder().encode('a,b')
    await fakeDevice(fixture, PHONE, {
      'Sample.blob': () => ({
        result: { files: [{ data: { channel: 0 } }], csv: { channel: 1 }, other: { channel: 7 } },
        blobs: [large, small],
      }),
    })
    const out = join(scratch(), 'nested/blobs')
    const first = await output(fixture, ['call', 'Sample.blob', '--out', out])
    expect(first).toMatchObject({ code: 0, stderr: '' })
    const result = JSON.parse(first.stdout)
    const data = result.files[0].data
    expect(data).toEqual({ channel: 0, file: expect.any(String), byteLength: large.length })
    expect(result.csv).toEqual({ channel: 1, file: expect.any(String), byteLength: 3 })
    // Not a reference to one of the reply's channels: left alone.
    expect(result.other).toEqual({ channel: 7 })
    expect(dirname(data.file)).toBe(out)
    expect(Buffer.compare(readFileSync(data.file), large)).toBe(0)
    expect(readFileSync(result.csv.file, 'utf8')).toBe('a,b')

    // A second run writes new files, and leaves the first ones.
    writeFileSync(data.file, 'kept')
    const second = JSON.parse((await output(fixture, ['call', 'Sample.blob', '--out', out])).stdout)
    expect(second.csv.file).not.toBe(result.csv.file)
    expect(readFileSync(data.file, 'utf8')).toBe('kept')
    expect(readdirSync(out)).toHaveLength(4)
  })

  it('leaves no half-written file after a timeout, and exits 4 when the device goes away mid-blob', async () => {
    const fixture = await hubFixture()
    const device = await fakeDevice(fixture, PHONE, { 'Sample.stuck': () => undefined })
    /** Answers `Sample.stuck` with a blob that gets some bytes and never ends. */
    const half = async () => {
      const { id } = await device.next((m) => m.method === 'Sample.stuck', 'the request')
      const channel = await device.link.openChannel({ signal: AbortSignal.timeout(5000) })
      device.send({ id, result: { channel: 0 }, channels: [channel.id] })
      void channel.readable.cancel()
      await channel.writable.getWriter().write(new Uint8Array(1000))
    }
    const out = scratch()
    const timedOut = cli(fixture, ['call', 'Sample.stuck', '--out', out, '--timeout', '1'])
    await half()
    await until(() => readdirSync(out).length === 1, 'the file')
    expect((await timedOut.done).code).toBe(5)
    expect(readdirSync(out)).toEqual([])

    const cut = cli(fixture, ['call', 'Sample.stuck', '--out', out])
    await half()
    await until(() => readdirSync(out).length === 1, 'the file')
    await device.link.close()
    const { code, stderr } = await cut.done
    expect(code).toBe(4)
    expect(stderr).toStartWith('the bytes of Sample.stuck did not all arrive: ')
    expect(readdirSync(out)).toEqual([])
  })

  it('saves to a temporary folder by default, and reports a blob the result never names', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, PHONE, {
      'Sample.blob': () => ({ result: { ok: true }, blobs: [new Uint8Array([1, 2])] }),
    })
    const { code, stdout, stderr } = await output(fixture, ['call', 'Sample.blob'])
    expect({ code, stdout }).toEqual({ code: 0, stdout: '{"ok":true}' })
    const [, file] = /^saved 2 bytes to (.+)$/.exec(stderr)!
    cleanup(() => rmSync(dirname(file!), { recursive: true, force: true }))
    expect(dirname(dirname(file!))).toBe(tmpdir().replace(/\/$/, ''))
    expect([...readFileSync(file!)]).toEqual([1, 2])
  })

  it('keeps a file name inside the folder whatever the method is called', async () => {
    const fixture = await hubFixture()
    const method = 'Sample.../../../escape'
    await fakeDevice(fixture, PHONE, { [method]: () => ({ result: { channel: 0 }, blobs: [new Uint8Array([1])] }) })
    const out = scratch()
    const { stdout } = await output(fixture, ['call', method, '--out', out])
    expect(dirname(JSON.parse(stdout).file)).toBe(out)
  })

  it('exits 1 when a blob cannot be written', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, PHONE, { 'Sample.blob': () => ({ result: {}, blobs: [new Uint8Array(10)] }) })
    const notAFolder = join(scratch(), 'file')
    writeFileSync(notAFolder, '')
    const { code, stderr } = await output(fixture, ['call', 'Sample.blob', '--out', notAFolder])
    expect(code).toBe(1)
    expect(stderr).toStartWith('cannot save the bytes of Sample.blob: ')
  })
})

describe('watch', () => {
  it('enables the domains and prints their events and bytes as JSON lines, until stopped', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE)
    const tablet = await fakeDevice(fixture, TABLET)
    const out = scratch()
    const watching = cli(fixture, ['watch', 'Sample', 'Zeta', '--device', 'Pixel_8', '--out', out], { tty: true })
    await until(() => watching.err.length > 0, 'the ready line')
    expect(watching.err).toEqual([`watching Sample, Zeta on ${tablet.key}`])
    expect(tablet.asked).toEqual(['Sample.enable', 'Zeta.enable'])
    expect(phone.asked).toEqual([])

    tablet.emit('Sample.tick', { seq: 1 })
    phone.emit('Sample.tick', { seq: 99 })
    // An event with bytes is still printed in its turn.
    const channel = await tablet.link.openChannel({ signal: AbortSignal.timeout(5000) })
    tablet.send({ method: 'Zeta.dump', params: { body: { channel: 0 } }, channels: [channel.id] })
    void channel.readable.cancel()
    tablet.emit('Zeta.done')
    const writer = channel.writable.getWriter()
    await writer.write(new Uint8Array([7, 8, 9]))
    await writer.close()
    await until(() => watching.out.length === 3, 'three events')

    const lines = watching.out.map((line) => JSON.parse(line))
    expect(lines[0]).toEqual({ method: 'Sample.tick', params: { seq: 1 }, device: tablet.key })
    expect(lines[1]).toMatchObject({ method: 'Zeta.dump', params: { body: { channel: 0, byteLength: 3 } } })
    expect([...readFileSync(lines[1].params.body.file)]).toEqual([7, 8, 9])
    expect(lines[2]).toEqual({ method: 'Zeta.done', device: tablet.key })

    watching.interrupt()
    expect((await watching.done).code).toBe(0)
    await until(() => tablet.asked.includes('Zeta.disable'), 'the disable')
  })

  it('goes on when the bytes of an event never arrive', async () => {
    const fixture = await hubFixture()
    const device = await fakeDevice(fixture, PHONE)
    const watching = cli(fixture, ['watch', 'Sample', '--out', scratch()])
    await until(() => watching.err.length > 0, 'the ready line')
    const channel = await device.link.openChannel({ signal: AbortSignal.timeout(5000) })
    device.send({ method: 'Sample.dump', params: { body: { channel: 0 } }, channels: [channel.id] })
    await device.sync()
    channel.abort()
    device.emit('Sample.tick')
    await until(() => watching.out.length === 2, 'both events')
    expect(JSON.parse(watching.out[0]!).params).toEqual({ body: { channel: 0 } })
    expect(watching.err[1]).toStartWith('the bytes of Sample.dump did not all arrive: ')
    watching.interrupt()
    expect((await watching.done).code).toBe(0)
  })

  it('keeps watching when the app restarts', async () => {
    const fixture = await hubFixture()
    const first = await fakeDevice(fixture, PHONE)
    const watching = cli(fixture, ['watch', 'Sample'])
    await until(() => watching.err.length > 0, 'the ready line')
    await first.link.close()
    await until(() => watching.err.length === 2, 'the disconnect')
    const second = await fakeDevice(fixture, PHONE)
    expect(second.key).toBe(first.key)
    await until(() => second.asked.includes('Sample.enable'), 'the hub to enable again')
    second.emit('Sample.tick', { seq: 1 })
    await until(() => watching.out.length === 1, 'the event')
    expect(watching.err.slice(1)).toEqual([`${first.key} disconnected; still watching`, `${first.key} connected again`])
    watching.interrupt()
    expect((await watching.done).code).toBe(0)
  })

  it('without a domain, prints what comes and goes, with no device to choose', async () => {
    const fixture = await hubFixture()
    const watching = cli(fixture, ['watch'])
    await until(() => watching.err.length > 0, 'the ready line')
    expect(watching.err).toEqual(['watching devices and domains'])
    const phone = await fakeDevice(fixture, PHONE)
    const tablet = await fakeDevice(fixture, TABLET)
    tablet.emit('Device.domainAdded', { name: 'Later', version: 1 })
    await until(() => watching.out.length === 3, 'three events')
    expect(watching.out.map((line) => JSON.parse(line))).toMatchObject([
      { method: 'Hub.deviceAdded', device: phone.key },
      { method: 'Hub.deviceAdded', device: tablet.key },
      { method: 'Device.domainAdded', params: { name: 'Later' }, device: tablet.key },
    ])
    watching.interrupt()
    await watching.done
  })

  it('filters Hub, Device and Target events by --device, and enables none of them', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE)
    const tablet = await fakeDevice(fixture, TABLET)
    const watching = cli(fixture, ['watch', 'Target', '--device', 'Pixel_8'])
    await until(() => watching.err.length > 0, 'the ready line')
    phone.emit('Target.created', { target: 'js', generation: 5 })
    await phone.sync()
    tablet.emit('Device.domainAdded', { name: 'Later', version: 1 })
    tablet.emit('Target.created', { target: 'js', generation: 6 })
    await until(() => watching.out.length > 0, 'the event')
    expect(watching.out.map((line) => JSON.parse(line))).toEqual([
      { method: 'Target.created', params: { target: 'js', generation: 6 }, device: tablet.key },
    ])
    expect(tablet.asked).toEqual([])
    watching.interrupt()
    await watching.done
  })

  it('exits 4 when a domain cannot be enabled, and 3 when the hub goes away', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, PHONE, {
      'Sample.enable': () => ({ error: { code: 'Internal', message: 'not today' } }),
    })
    expect(await output(fixture, ['watch', 'Sample'])).toEqual({ code: 4, stdout: '', stderr: 'Internal: not today' })

    const watching = cli(fixture, ['watch'])
    await until(() => watching.err.length > 0, 'the ready line')
    await fixture.hub.stop()
    expect(await watching.done).toMatchObject({ code: 3 })
    expect(watching.err.at(-1)).toBe('the hub closed the connection')
  })
})

describe('the command line', () => {
  it('has help on every command, with examples', async () => {
    for (const command of [[], ['devices'], ['domains'], ['call'], ['watch']]) {
      const { code, stdout } = await output(undefined, [...command, '--help'])
      expect(code).toBe(0)
      expect(stdout).toContain('Usage: nitro-ui-debugger ')
      expect(stdout).toContain('Examples:\n  nitro-ui-debugger ')
    }
    expect((await output(undefined, ['call', '-h'])).stdout).toContain('--timeout <s>')
  })

  it('exits 1 on a bad command line, before connecting', async () => {
    const bad = [
      [],
      ['nope'],
      ['devices', 'extra'],
      ['devices', '--device', 'a'],
      ['domains', '--timeout', '1'],
      ['call'],
      ['call', 'Sample'],
      ['call', 'sample.ping'],
      ['call', 'Sample.ping', '{oops'],
      ['call', 'Sample.ping', '{}', '{}'],
      ['call', 'Sample.ping', '--timeout', '0'],
      ['call', 'Sample.ping', '--timeout', 'soon'],
      ['call', 'Hub.time', '--device', 'a'],
      ['call', 'Sample.ping', '--device', ''],
      ['watch', 'Sample.tick'],
      ['devices', '--wat'],
      ['devices', '--url', 'http://127.0.0.1:9230/tool'],
      ['devices', '--url', 'not a url'],
    ]
    for (const argv of bad) {
      const { code, stdout, stderr } = await output(undefined, argv)
      expect({ argv, code, stdout }).toEqual({ argv, code: 1, stdout: '' })
      expect(stderr).toContain('nitro-ui-debugger')
    }
  })

  it('exits 3 when there is no hub', async () => {
    const fixture = await hubFixture()
    await fixture.hub.stop()
    for (const argv of [['devices'], ['domains'], ['call', 'Sample.ping'], ['watch', 'Sample']]) {
      const { code, stderr } = await output(fixture, argv)
      expect(code).toBe(3)
      expect(stderr).toStartWith(`cannot reach the hub at ${fixture.url('/tool')}.`)
    }
  })
})

describe('the process', () => {
  it('prints JSON into a pipe, whole however large, and exits with the code', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, PHONE, { 'Sample.large': () => ({ result: 'x'.repeat(900_000) }) })
    const url = ['--url', fixture.url('/tool')]
    const large = await spawn(['call', 'Sample.large', ...url]).done
    expect(large.stderr).toBe('')
    expect(large.stdout.length).toBe(900_003)
    expect(large.code).toBe(0)
    const missing = await spawn(['call', 'Sample.nope', ...url]).done
    expect(missing).toEqual({ code: 4, stdout: '', stderr: 'MethodNotFound: no method Sample.nope\n' })
    const none = await spawn(['call', 'Sample.large', '--device', 'zzz', ...url]).done
    expect(none.code).toBe(2)
  }, 30_000)

  it('watch exits 0 on SIGINT and on SIGTERM, and disables what it enabled', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE)
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const watching = spawn(['watch', 'Sample', '--url', fixture.url('/tool')])
      await until(() => watching.seen.stderr.includes('watching Sample'), 'the ready line', 10_000)
      phone.asked.length = 0
      phone.emit('Sample.tick', { seq: 1 })
      await until(() => watching.seen.stdout.includes('\n'), 'the event')
      watching.child.kill(signal)
      const { code, stdout } = await watching.done
      expect(watching.child.signalCode).toBeNull()
      expect({ code, stdout }).toEqual({
        code: 0,
        stdout: `{"method":"Sample.tick","params":{"seq":1},"device":"${phone.key}"}\n`,
      })
      await until(() => phone.asked.includes('Sample.disable'), 'the disable')
    }
  }, 30_000)

  it('watch ends quietly when its reader goes away', async () => {
    const fixture = await hubFixture()
    const phone = await fakeDevice(fixture, PHONE)
    const child = Bun.spawn(
      ['sh', '-c', '"$0" "$1" watch Sample --url "$2" | head -n 1', process.execPath, bin, fixture.url('/tool')],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    cleanup(() => child.kill(9))
    await until(() => phone.asked.includes('Sample.enable'), 'the enable', 10_000)
    let seq = 0
    const ticking = setInterval(() => phone.emit('Sample.tick', { seq: ++seq }), 20)
    cleanup(() => clearInterval(ticking))
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    clearInterval(ticking)
    expect(code).toBe(0)
    expect(stdout.trim().split('\n')).toHaveLength(1)
    expect(stderr).toBe(`watching Sample on ${phone.key}\n`)
    await until(() => phone.asked.includes('Sample.disable'), 'the CLI to be gone')
  }, 30_000)

  it('is what the package installs as `nitro-ui-debugger`', async () => {
    const root = join(import.meta.dir, '../..')
    const { bin: declared } = await Bun.file(join(root, 'package.json')).json()
    expect(join(root, declared['nitro-ui-debugger'])).toBe(bin)
    // Run through its own first line, as the link in `node_modules/.bin` is.
    const child = Bun.spawn([bin, '--help'], { stdout: 'pipe' })
    expect(await new Response(child.stdout).text()).toContain('Usage: nitro-ui-debugger <command>')
    expect(await child.exited).toBe(0)
  })
})

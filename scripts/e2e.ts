// The whole stack on 2 iOS simulators and 1 Android emulator: the example app, `nitro-ui start` with its hub,
// and tools talking to it. Prints `ok` or `FAIL` for each assertion, cleans up, exits non-zero on a failure.
//
//   bun scripts/e2e.ts [--ios | --android] [--skip-build] [--avd Pixel_8] [--simulators 2] [--soak 10]
//
// --skip-build installs the Debug apps the last run built and kept in apps/example/.nitro/e2e.
// --soak is how long, in seconds, the devices sit idle behind the proxy of section 8 before it freezes.
//
// Section 8 replaces the dev server's hub with one of its own on port 9231, behind a proxy on 9230.
//
// It creates the simulators Debug-E2E-A and Debug-E2E-B and deletes them at the end, and starts a
// `-read-only` instance of the AVD and kills it. It never touches another simulator or emulator. Ports
// 8081 and 9230 must be free.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { parseArgs, isDeepStrictEqual } from 'node:util'

import { checksum, pattern } from '../apps/example/src/debug/pattern'
import { startHub } from '../packages/debugger/plugin/hub'
import { createLogger } from '../packages/debugger/plugin/log'
import {
  app,
  appId,
  artifact,
  bootSimulator,
  buildAndroid,
  buildIOS,
  check,
  createSimulator,
  defer,
  devServerPort,
  DeviceLog,
  DevServer,
  Emulator,
  expect,
  fail,
  hubLog,
  hubPort,
  installIOS,
  launchIOS,
  log,
  main,
  repo,
  requireArtifact,
  requireFreePorts,
  section,
  sh,
  skip,
  terminateIOS,
  Tool,
  waitFor,
  type DeviceInfo,
  type Message,
  type Simulator,
} from './e2e-lib'
import { FreezeProxy } from './e2e-proxy'

const { values: flags } = parseArgs({
  options: {
    ios: { type: 'boolean', default: false },
    android: { type: 'boolean', default: false },
    'skip-build': { type: 'boolean', default: false },
    avd: { type: 'string', default: 'Pixel_8' },
    simulators: { type: 'string', default: '2' },
    soak: { type: 'string', default: '10' },
  },
})
const ios = flags.ios || !flags.android
const android = flags.android || !flags.ios
const soakSeconds = Number(flags.soak)
/** Where section 8's own hub listens; the proxy in front of it takes the apps' port. */
const behindProxy = 9231

const deviceCheck = join(repo, 'packages/debugger/test/device/device-check.ts')
const sampleCheck = join(app, 'Modules/ThirdPartySample/tools/check.ts')
/** The sample libraries' domains: through the C header, the Swift and Kotlin APIs, and the JS API. */
const samples = ['Sample', 'SampleSwiftKotlin', 'SampleJs']

/** A device of this run, as the script knows it and, once connected, as the hub names it. */
type Target = {
  label: string
  matches: (info: DeviceInfo) => boolean
  sampleArgs: string[]
  /** relaunches the app without a dev server URL, after killing it */
  terminate: () => Promise<unknown>
  coldLaunch: () => Promise<unknown>
  /** the app's native debugger log */
  nativeLog: DeviceLog
  key: string
}

type State = { connected: boolean; connectionId: string; processId: string; generation: number }

let tool: Tool

const state = (target: Target) => tool.result('Device.state', undefined, target.key) as Promise<State>

const has = (info: DeviceInfo, domain: string) => info.domains.some(({ name }) => name === domain)

/** Waits until every target is connected with the samples' domains and the app's `DeviceCheck`. */
async function connected(targets: Target[], timeoutMs = 120_000): Promise<DeviceInfo[]> {
  let seen: DeviceInfo[] = []
  try {
    return await waitFor(
      `${targets.map((t) => t.label).join(', ')} to connect`,
      async () => {
        seen = await tool.devices()
        const found = targets.map((target) => seen.find((info) => target.matches(info)))
        if (!found.every((info) => info && [...samples, 'DeviceCheck'].every((name) => has(info, name)))) return undefined
        targets.forEach((target, i) => (target.key = found[i]!.deviceKey))
        return found as DeviceInfo[]
      },
      timeoutMs,
    )
  } catch (error) {
    const names = seen.map((d) => `${d.name} [${d.domains.map((x) => x.name).join(',')}]`)
    throw new Error(`${(error as Error).message}; the hub lists: ${names.join('; ') || 'nothing'}`)
  }
}

/** Runs one of the existing tool checks; its lines are printed indented, and its first failure is returned. */
async function subprocess(command: string[], env: Record<string, string> = {}): Promise<string> {
  const { code, stdout, stderr } = await sh(command, { env })
  for (const line of `${stdout}${stderr}`.trimEnd().split('\n')) console.log(`    | ${line.slice(0, 220)}`)
  // Bun prints the throwing source line above the error, so take the `error:` line before anything like it.
  const lines = `${stderr}\n${stdout}`.split('\n')
  const reason = lines.find((line) => line.startsWith('error:')) ?? lines.find((line) => /FAIL|timed out/.test(line))
  expect(code === 0, reason?.trim() ?? `${command.join(' ')} exited ${code}`)
  return stdout
}

/** `device-check.ts`: the JS round trip, `enable` / `disable`, and blobs. */
async function checkDeviceCheck(target: Target, sizes: number[], many: number, port = hubPort): Promise<string> {
  const out = await subprocess(['bun', deviceCheck, 'check', ...sizes.map(String)], {
    DEVICE: target.key,
    MANY: String(many),
    HUB_PORT: String(port),
  })
  expect(out.includes('all checks passed'), 'device-check.ts did not finish')
  for (const size of sizes) expect(out.includes(`ok: blob ${size}:`), `no result for the ${size} byte blob`)
  if (many) expect(out.includes(`ok: ${many} of ${many} blobs`), `no result for the ${many} small blobs`)
  const blobs = sizes.length ? `, blobs of ${sizes.map((size) => `${size / 1024} KiB`).join(' / ')}` : ''
  return `round trip, enable/disable${blobs}${many ? `, ${many} small blobs on one socket` : ''}`
}

async function checkSample(target: Target, domain: string): Promise<string> {
  const url = `ws://localhost:${hubPort}/tool`
  const out = await subprocess(['bun', sampleCheck, '--domain', domain, '--url', url, ...target.sampleArgs])
  return `${out.split('\n').filter((line) => line.startsWith('ok ')).length} checks of ThirdPartySample/tools/check.ts`
}

// Assertion 2: a reload keeps the socket, and announces the runtimes in the order of D-8 and D-10.

async function reloadTwice(server: DevServer, targets: Target[]): Promise<void> {
  const before = new Map<Target, State>()
  for (const target of targets) before.set(target, await state(target))
  for (const round of [1, 2]) {
    const from = tool.events.length
    const old = new Map<Target, number>()
    for (const target of targets) old.set(target, (await state(target)).generation)
    server.reload()
    for (const target of targets) {
      await check(`2 reload ${round} on ${target.label}`, async () => {
        const was = old.get(target)!
        const now = was + 1
        const wanted: [string, (m: Message) => boolean][] = [
          ['Device.domainRemoved', (m) => m.method === 'Device.domainRemoved' && m.params.name === 'DeviceCheck'],
          [`Target.destroyed(${was})`, (m) => m.method === 'Target.destroyed' && m.params.generation === was],
          [`Target.created(${now})`, (m) => m.method === 'Target.created' && m.params.generation === now],
          [
            `Device.domainAdded(${now})`,
            (m) => m.method === 'Device.domainAdded' && m.params.name === 'DeviceCheck' && m.params.generation === now,
          ],
        ]
        const at: number[] = []
        for (const [name, match] of wanted) {
          at.push(await tool.event((m) => m.device === target.key && match(m), from, `${name} after the reload`))
        }
        const [removed, destroyed, created, added] = at as [number, number, number, number]
        const seen = tool.events.slice(from).filter((e) => e.message.device === target.key)
        const order = seen.map((e) => e.message.method).join(', ')
        // D-10: the new runtime's events may come between the old domain's removal and the old target's end.
        expect(removed < destroyed, `Target.destroyed came before Device.domainRemoved: ${order}`)
        expect(created < added, `Device.domainAdded came before Target.created: ${order}`)
        expect(removed < added, `the old domain was removed after the new one was added: ${order}`)
        expect(!seen.some((e) => e.message.method!.startsWith('Hub.')), `the device left the hub: ${order}`)
        const after = await state(target)
        const first = before.get(target)!
        expect(after.connectionId === first.connectionId, `connectionId changed to ${after.connectionId}`)
        expect(after.processId === first.processId, 'the process restarted')
        expect(after.generation === now, `Device.state says generation ${after.generation}, not ${now}`)
        const listed = at.map((index) => [index, wanted[at.indexOf(index)]![0]] as const).sort((a, b) => a[0] - b[0])
        return `${listed.map(([, name]) => name).join(' → ')}; connectionId ${after.connectionId.slice(0, 8)} kept`
      })
    }
    // Hot reload clients register after the bundle runs; the next `r` must reach them.
    await Bun.sleep(2000)
  }
}

// Assertion 5: two tools, two devices, the same request ids.

async function crossTalk(a: Target, b: Target): Promise<void> {
  const nonce = crypto.randomUUID().slice(0, 8)
  const tools = [await Tool.connect('e2e one', 5000), await Tool.connect('e2e two', 5000)]
  const sent = new Map<Target, string[]>([
    [a, []],
    [b, []],
  ])
  const requests = tools.flatMap((client, t) =>
    Array.from({ length: 40 }, (_, i) => {
      // Each tool alternates, in opposite phase, so one id is in flight to each device at a time.
      const target = (i + t) % 2 === 0 ? a : b
      const tag = `${nonce}-tool${t}-${i}`
      sent.get(target)!.push(tag)
      return { tag, target, reply: client.call('DeviceCheck.echo', { tag }, target.key) }
    }),
  )
  const replies = await Promise.all(requests.map((request) => request.reply))
  await check('5 two tools at once each get their own replies', async () => {
    replies.forEach((reply, i) => {
      const { tag, target } = requests[i]!
      expect(!reply.error, `${tag}: ${reply.error?.code}: ${reply.error?.message}`)
      expect(reply.result.echo.tag === tag, `the reply to ${tag} echoes ${reply.result.echo.tag}`)
      expect(reply.device === target.key, `the reply to ${tag} names another device`)
    })
    await Bun.sleep(500)
    const strays = tools.reduce((count, client) => count + client.strays.length, 0)
    expect(strays === 0, `${strays} replies arrived that nobody waited for`)
    return `${replies.length} requests from 2 tools with the same ids, to two devices; every reply to its sender`
  })
  await check("5 requests to one device never reach the other", async () => {
    for (const target of [a, b]) {
      const { tags } = (await tool.result('DeviceCheck.tags', undefined, target.key)) as { tags: string[] }
      const got = tags.filter((tag) => tag.startsWith(nonce)).sort()
      const wanted = [...sent.get(target)!].sort()
      expect(
        isDeepStrictEqual(got, wanted),
        `${target.label} served ${got.length} tags, ${wanted.length} were sent to it; extra: ${got.filter((t) => !wanted.includes(t)).slice(0, 3)}`,
      )
    }
    return `${a.label} served exactly its ${sent.get(a)!.length}, ${b.label} exactly its ${sent.get(b)!.length}`
  })
  for (const client of tools) client.close()
}

// Assertion 7: a cold start connects with the saved URL, before JS.

async function coldStart(target: Target): Promise<void> {
  await check(`7 cold start of ${target.label} connects before JS`, async () => {
    const before = await state(target)
    const key = target.key
    let from = tool.events.length
    await target.terminate()
    await tool.event((m) => m.method === 'Hub.deviceRemoved' && m.device === key, from, 'the device to leave', 30_000)
    from = tool.events.length
    await target.coldLaunch()
    const added = await tool.event((m) => m.method === 'Hub.deviceAdded' && m.device === key, from, 'the device back')
    // Native code answers at once. A socket that JS opened would already have a runtime: generation 1.
    const early = await state(target)
    expect(early.processId !== before.processId, 'the process did not restart')
    expect(early.generation === 0, `a JS runtime already existed when it connected (generation ${early.generation})`)
    const created = await tool.event(
      (m) => m.method === 'Target.created' && m.device === key && m.params.generation === 1,
      from,
      'Target.created',
    )
    await connected([target])
    const gap = Math.round(tool.events[created]!.at - tool.events[added]!.at)
    return `new processId, generation 0 on connect, Target.created(1) ${gap} ms later, no dev server URL passed`
  })
}

// Assertion 4b: the command-line tool, run from the app's folder as a user runs it.

const cli = (...args: string[]) => sh(['bunx', '--no-install', 'nitro-ui-debugger', ...args], { cwd: app })

/** A command that must succeed, and the one JSON value it printed. */
async function cliJson(...args: string[]): Promise<any> {
  const { code, stdout, stderr } = await cli(...args)
  expect(code === 0, `${args.join(' ')} exited ${code}: ${stderr || stdout}`)
  expect(stdout.trimEnd().split('\n').length === 1, `${args.join(' ')} printed more than one line: ${stdout.slice(0, 300)}`)
  return JSON.parse(stdout)
}

/** `watch` until two events arrive, then SIGINT. */
async function cliWatch(device: string): Promise<string> {
  // The installed link itself, not `bunx`, so the signal reaches the CLI.
  const command = [join(app, 'node_modules/.bin/nitro-ui-debugger'), 'watch', 'SampleSwiftKotlin', '--device', device]
  const child = Bun.spawn(command, { cwd: app, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  try {
    let stdout = ''
    const reading = (async () => {
      for await (const chunk of child.stdout) stdout += new TextDecoder().decode(chunk)
    })()
    await waitFor('two events from watch', () => stdout.split('\n').length > 2, 15_000, 50)
    child.kill('SIGINT')
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text(), reading])
    expect(code === 0 && child.signalCode === null, `watch ended with ${child.signalCode ?? code}: ${stderr}`)
    const events = stdout.trimEnd().split('\n').map((line) => JSON.parse(line))
    expect(events.every((e) => e.method === 'SampleSwiftKotlin.tick'), `watch printed ${stdout.slice(0, 300)}`)
    const [first, second] = events.map((e) => e.params.seq as number)
    expect(second === first! + 1, `ticks ${first} and ${second} are not in a row`)
    return `${events.length} tick events as JSON lines, exit 0 on SIGINT`
  } finally {
    child.kill()
  }
}

async function commandLine(targets: Target[], sims: Target[], emulated: Target[]): Promise<void> {
  await check('4b `nitro-ui-debugger devices` lists every device', async () => {
    const listed = (await cliJson('devices')) as DeviceInfo[]
    for (const target of targets) {
      const device = listed.find((info) => info.deviceKey === target.key)
      expect(device && target.matches(device), `${target.label} is not in ${JSON.stringify(listed)}`)
      expect(device.appId === appId && has(device, 'SampleSwiftKotlin'), `${target.label}: ${JSON.stringify(device)}`)
    }
    return listed.map((d) => `${d.platform} ${d.simulatorUdid ?? d.avdName}`).join(', ')
  })
  if (targets.length > 1) {
    await check('4b without --device it lists the devices and exits 2', async () => {
      const { code, stdout, stderr } = await cli('call', 'SampleSwiftKotlin.ping')
      expect(code === 2 && stdout === '', `exit ${code}, stdout ${stdout}`)
      expect(targets.every((target) => stderr.includes(target.key)), stderr)
      return stderr.split('\n')[0]
    })
  }

  const picked = [
    ...sims.slice(0, 1).map((target) => ({ target, device: target.sampleArgs[1]!, by: 'simulator UDID' })),
    ...emulated.map((target) => ({ target, device: target.sampleArgs[1]!, by: 'AVD name' })),
  ]
  const out = mkdtempSync(join(tmpdir(), 'e2e-cli-'))
  defer("delete the CLI's blobs", () => rmSync(out, { recursive: true, force: true }))
  for (const { target, device, by } of picked) {
    await check(`4b call SampleSwiftKotlin.ping on ${target.label}`, async () => {
      const params = { n: Date.now(), text: 'zażółć 🙂' }
      const result = await cliJson('call', 'SampleSwiftKotlin.ping', JSON.stringify(params), '--device', device)
      expect(isDeepStrictEqual(result, { pong: true, echo: params }), `replied ${JSON.stringify(result)}`)
      return `chosen by ${by}, replied ${JSON.stringify(result)}`
    })
    await check(`4b call DeviceCheck.blob on ${target.label} saves the file`, async () => {
      const size = 1024 * 1024 + 7
      const prefix = target.key.slice(0, 10)
      const params = JSON.stringify({ size })
      const result = await cliJson('call', 'DeviceCheck.blob', params, '--device', prefix, '--out', out)
      const bytes = new Uint8Array(await Bun.file(result.body.file).arrayBuffer())
      expect(result.body.byteLength === size && bytes.length === size, `${bytes.length} bytes, not ${size}`)
      expect(checksum(bytes) === result.checksum && Buffer.compare(bytes, pattern(size)) === 0, 'the bytes differ')
      return `chosen by key prefix, ${size} bytes in ${relative(out, result.body.file)}, intact`
    })
    await check(`4b watch SampleSwiftKotlin on ${target.label}`, () => cliWatch(device))
  }
  await check('4b a protocol error is `code: message` and exit 4', async () => {
    const { code, stderr } = await cli('call', 'SampleSwiftKotlin.nope', '--device', picked[0]!.device)
    expect(code === 4 && stderr.startsWith('MethodNotFound: '), `exit ${code}: ${stderr}`)
    return stderr.trim()
  })
}

// Assertion 8: a network that dies without closing anything. Both sides notice within about 6 s.

/** The device's own line when its heartbeat gives a socket up. */
const gaveUp = /closed with 4002/
const clock = (at: number) => new Date(at).toISOString().slice(11, 23)
const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`
/**
 * Whether a time measured from the freeze, to the device's close line or to `Hub.deviceRemoved`, fits the
 * heartbeat: the side closes 6 s after its first ping the frozen path leaves unanswered, and that ping
 * goes out within 2 s of the freeze. So 6 to 8 s, and 1 s of room for log delivery and a busy Mac (the hub's own 2 s tick often lands at 8 s).
 */
const inTime = (ms: number) => ms >= 5500 && ms <= 9000

async function silentNetwork(server: DevServer, targets: Target[]): Promise<void> {
  await check('8 no heartbeat closed a socket in the run so far', async () => {
    for (const { label, nativeLog } of targets) {
      const line = nativeLog.find(gaveUp)
      expect(!line, `${label}: ${line?.text}`)
      expect(nativeLog.find(/connected to/), `${label}: its log stream shows nothing, so this proves nothing`)
    }
    return `reloads, blobs, a hub restart and cold starts: ${targets.map((t) => `${t.label} ${t.nativeLog.lines.length} lines`).join(', ')}`
  })

  tool.close()
  await server.stop()
  const hubLogger = createLogger({ logFile: hubLog })
  const hub = startHub({ port: behindProxy, logger: hubLogger })
  defer('stop the hub behind the proxy', () => hub.stop())
  await hub.ready
  const proxy = await FreezeProxy.start(hubPort, behindProxy)
  defer('stop the proxy', () => proxy.stop())
  log(`a proxy on ${hubPort} now forwards to a hub on ${behindProxy}`)
  tool = await Tool.connect('e2e behind the proxy', 30_000, behindProxy)
  await connected(targets)

  const before = new Map<Target, State>()
  for (const target of targets) before.set(target, await state(target))
  const quiet = await check(`8 behind the proxy nobody is dropped, idle for ${soakSeconds} s and under a 6 MiB blob`, async () => {
    const from = tool.events.length
    const since = Date.now()
    proxy.longestPingGapMs = 0
    log(`idle from ${clock(since)}`)
    await Bun.sleep(soakSeconds * 1000)
    const idle = proxy.longestPingGapMs
    for (const target of targets) await checkDeviceCheck(target, [6 * 1024 * 1024], 0, behindProxy)
    const left = tool.events.slice(from).filter((e) => e.message.method === 'Hub.deviceRemoved')
    expect(left.length === 0, `the hub removed ${left.map((e) => e.message.device)}`)
    for (const target of targets) {
      expect(!target.nativeLog.find(/lost |closed with/, since), `${target.label}: ${target.nativeLog.find(/lost |closed with/, since)?.text}`)
      expect((await state(target)).connectionId === before.get(target)!.connectionId, `${target.label}: a new connectionId`)
    }
    expect(idle > 0 && idle < 3000, `a device went ${seconds(idle)} without a ping while idle`)
    return `${clock(since)}–${clock(Date.now())}: no removal, no lost socket, same connectionIds; longest gap between a device's pings while idle ${seconds(idle)}`
  })
  if (!quiet) return

  // A reply to a request makes a device ping, which restarts its 2 s cycle. Frozen right after the last
  // one, a device would always take the longest, 8 s; 1 s later it is mid-cycle, about 7 s.
  await Bun.sleep(1000)
  const from = tool.events.length
  const closes = proxy.closes.length
  const frozenAt = Date.now()
  const frozenTick = performance.now()
  proxy.freeze()
  log(`proxy frozen at ${clock(frozenAt)}: nothing gets through, nothing is closed`)
  await Promise.all(
    targets.flatMap((target) => [
      check(`8 the hub drops ${target.label}`, async () => {
        const index = await tool.event(
          (m) => m.method === 'Hub.deviceRemoved' && m.device === target.key,
          from,
          'Hub.deviceRemoved',
          20_000,
        )
        const after = tool.events[index]!.at - frozenTick
        expect(inTime(after), `Hub.deviceRemoved came ${seconds(after)} after the freeze`)
        return `Hub.deviceRemoved ${seconds(after)} after the freeze`
      }),
      check(`8 ${target.label} gives the socket up`, async () => {
        const line = await target.nativeLog.line(gaveUp, frozenAt, 'the heartbeat close in the device log')
        expect(inTime(line.at - frozenAt), `the close was logged ${seconds(line.at - frozenAt)} after the freeze`)
        console.log(`    | ${clock(line.at)} ${line.text.slice(0, 200)}`)
        // The next attempt reaches the frozen proxy, and is given up after 5 s.
        const attempt = await target.nativeLog.line(/cannot reach/, line.at, 'an attempt to time out')
        console.log(`    | ${clock(attempt.at)} ${attempt.text.slice(0, 200)}`)
        const waited = attempt.at - line.at
        expect(waited >= 6000 && waited <= 9000, `the attempt was given up ${seconds(waited)} after the close`)
        return `closed ${seconds(line.at - frozenAt)} after the freeze; the retry 2 s later was given up after 5 s`
      }),
    ]),
  )
  await check('8 the devices closed with 4002', async () => {
    const sent = proxy.closes.slice(closes)
    const codes = sent.map((close) => `${close.code} "${close.reason}" at +${seconds(close.at - frozenAt)}`)
    expect(sent.filter((close) => close.code === 4002).length === targets.length, `close frames: ${codes.join(', ') || 'none'}`)
    return `close frames held by the proxy: ${codes.join(', ')}`
  })

  const again = tool.events.length
  const thawedAt = Date.now()
  proxy.thaw()
  log(`proxy thawed at ${clock(thawedAt)}`)
  await check('8 every device reconnects once the path works', async () => {
    const lines: string[] = []
    for (const target of targets) {
      await tool.event((m) => m.method === 'Hub.deviceAdded' && m.device === target.key, again, `${target.label} back`, 20_000)
      const line = await target.nativeLog.line(/connected to/, thawedAt, `${target.label} to log the connection`)
      const now = await state(target)
      const was = before.get(target)!
      expect(now.processId === was.processId, `${target.label}: the app restarted`)
      expect(now.connectionId !== was.connectionId, `${target.label}: the connectionId did not change`)
      lines.push(`${target.label} ${seconds(line.at - thawedAt)} after the thaw`)
    }
    return `same processId, new connectionId: ${lines.join(', ')}`
  })
}

await main(async () => {
  await requireFreePorts(devServerPort, hubPort, behindProxy)
  rmSync(join(app, '.nitro/e2e/dev-server.log'), { force: true })
  rmSync(hubLog, { force: true })
  defer('print where the logs are', () =>
    log(`hub log: ${relative(repo, hubLog)}; dev server and build logs: apps/example/.nitro/e2e/`),
  )

  section('setup')
  const simulators: Simulator[] = []
  const names = ['Debug-E2E-A', 'Debug-E2E-B'].slice(0, Number(flags.simulators))
  if (ios) for (const name of names) simulators.push(await createSimulator(name))
  // Both builds come before anything boots, while the disk has the most room.
  const iosApp = !ios
    ? ''
    : flags['skip-build']
      ? await requireArtifact(artifact('ios', 'debug'))
      : await buildIOS('debug', simulators[0]!.udid)
  const apk = !android
    ? ''
    : flags['skip-build']
      ? await requireArtifact(artifact('android', 'debug'))
      : await buildAndroid('debug')

  for (const sim of simulators) {
    await bootSimulator(sim)
    await installIOS(sim, iosApp)
    log(`installed on ${sim.name}`)
  }
  let emulator: Emulator | undefined
  if (android) {
    emulator = await Emulator.start(flags.avd)
    await emulator.install(apk)
    // The hub's port is reversed by the plugin; the dev server's is not.
    await emulator.reverse(devServerPort)
    log(`installed on ${emulator.serial}`)
  }

  const nativeLogs = [...simulators.map((sim) => DeviceLog.simulator(sim)), ...(emulator ? [DeviceLog.emulator(emulator)] : [])]

  let server = await DevServer.start()
  const targets: Target[] = simulators.map((sim, i) => ({
    label: `iOS ${'AB'[i]}`,
    matches: (info) => info.platform === 'ios' && info.simulatorUdid === sim.udid,
    sampleArgs: ['--udid', sim.udid],
    terminate: () => terminateIOS(sim),
    coldLaunch: () => launchIOS(sim, false),
    nativeLog: nativeLogs[i]!,
    key: '',
  }))
  if (emulator) {
    const running = emulator
    targets.push({
      label: 'Android',
      matches: (info) => info.platform === 'android' && info.avdName === running.avd,
      sampleArgs: ['--avd', running.avd],
      terminate: () => running.stop(),
      coldLaunch: () => running.launch(false),
      nativeLog: nativeLogs[simulators.length]!,
      key: '',
    })
  }
  for (const sim of simulators) await launchIOS(sim, true)
  await emulator?.launch(true)

  section('1 devices connect')
  tool = await Tool.connect('e2e')
  const ready = await check('1 every device connects with its own identity', async () => {
    const infos = await connected(targets, 180_000)
    const keys = infos.map((info) => info.deviceKey)
    expect(new Set(keys).size === keys.length, `device keys repeat: ${keys.join(', ')}`)
    expect(!keys.some((key) => key.includes('#')), `a suffixed key: ${keys.join(', ')}`)
    expect(infos.every((info) => info.appId === appId), `appIds: ${infos.map((info) => info.appId)}`)
    return infos
      .map((info, i) => {
        const label = info.platform === 'ios' ? `simulatorUdid ${info.simulatorUdid}` : `avdName ${info.avdName}`
        return `${targets[i]!.label} ${info.deviceKey.slice(0, 12)}… ${label}`
      })
      .join('; ')
  })
  // Nothing later means anything without the devices.
  if (!ready) return

  const sims = targets.slice(0, simulators.length)
  const emulated = targets.slice(simulators.length)

  section('2 reloads keep the socket')
  await reloadTwice(server, [...sims.slice(0, 1), ...emulated])

  section('3 DeviceCheck')
  await connected(targets)
  for (const target of targets) {
    await check(`3 DeviceCheck on ${target.label}`, () =>
      checkDeviceCheck(target, [256 * 1024, 1024 * 1024, 6 * 1024 * 1024], 100),
    )
  }

  section('4 sample libraries')
  for (const target of targets) {
    for (const domain of samples) await check(`4 ${domain} on ${target.label}`, () => checkSample(target, domain))
  }

  section('4b the command-line tool')
  await commandLine(targets, sims, emulated)

  section('5 two simulators at once')
  if (sims.length === 2) await crossTalk(sims[0]!, sims[1]!)
  else skip('5 needs the two simulators')

  section('6 hub restart')
  const before = new Map<Target, State>()
  for (const target of targets) before.set(target, await state(target))
  tool.close()
  await server.stop()
  log('the dev server and its hub are down')
  await Bun.sleep(3000)
  server = await DevServer.start()
  const back = await check('6 every device reconnects by itself', async () => {
    tool = await Tool.connect('e2e after restart')
    await connected(targets)
    const lines: string[] = []
    for (const target of targets) {
      const now = await state(target)
      const was = before.get(target)!
      expect(now.processId === was.processId, `${target.label}: the app restarted`)
      expect(now.connectionId !== was.connectionId, `${target.label}: the connectionId did not change`)
      lines.push(`${target.label} same processId, new connectionId`)
    }
    return lines.join('; ')
  })
  if (back) {
    for (const target of targets) {
      for (const domain of samples) {
        await check(`6 ${domain} on ${target.label} after the restart`, () => checkSample(target, domain))
      }
      await check(`6 DeviceCheck on ${target.label} after the restart`, () =>
        checkDeviceCheck(target, [256 * 1024], 0),
      )
    }
  }

  section('7 cold start')
  if (back) for (const target of [...sims.slice(0, 1), ...emulated]) await coldStart(target)
  else fail('7 cold start', 'not run: the devices did not come back')

  section('8 a silent network')
  if (back) await silentNetwork(server, targets)
  else fail('8 a silent network', 'not run: the devices did not come back')
  tool.close()
})

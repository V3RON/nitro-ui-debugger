// The whole stack on 2 iOS simulators and 1 Android emulator: the example app, `nitro-ui start` with its hub,
// and tools talking to it. Prints `ok` or `FAIL` for each assertion, cleans up, exits non-zero on a failure.
//
//   bun scripts/e2e.ts [--ios | --android] [--skip-build] [--avd Pixel_8]
//
// --skip-build installs the Debug apps the last run built and kept in apps/example/.nitro/e2e.
//
// It creates the simulators Debug-E2E-A and Debug-E2E-B and deletes them at the end, and starts a
// `-read-only` instance of the AVD and kills it. It never touches another simulator or emulator. Ports
// 8081 and 9230 must be free.
import { rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseArgs, isDeepStrictEqual } from 'node:util'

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

const { values: flags } = parseArgs({
  options: {
    ios: { type: 'boolean', default: false },
    android: { type: 'boolean', default: false },
    'skip-build': { type: 'boolean', default: false },
    avd: { type: 'string', default: 'Pixel_8' },
  },
})
const ios = flags.ios || !flags.android
const android = flags.android || !flags.ios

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
async function checkDeviceCheck(target: Target, sizes: number[], many: number): Promise<string> {
  const out = await subprocess(['bun', deviceCheck, 'check', ...sizes.map(String)], {
    DEVICE: target.key,
    MANY: String(many),
    HUB_PORT: String(hubPort),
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

await main(async () => {
  await requireFreePorts(devServerPort, hubPort)
  rmSync(join(app, '.nitro/e2e/dev-server.log'), { force: true })
  rmSync(hubLog, { force: true })
  defer('print where the logs are', () =>
    log(`hub log: ${relative(repo, hubLog)}; dev server and build logs: apps/example/.nitro/e2e/`),
  )

  section('setup')
  const simulators: Simulator[] = []
  if (ios) for (const name of ['Debug-E2E-A', 'Debug-E2E-B']) simulators.push(await createSimulator(name))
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

  let server = await DevServer.start()
  const targets: Target[] = simulators.map((sim, i) => ({
    label: `iOS ${'AB'[i]}`,
    matches: (info) => info.platform === 'ios' && info.simulatorUdid === sim.udid,
    sampleArgs: ['--udid', sim.udid],
    terminate: () => terminateIOS(sim),
    coldLaunch: () => launchIOS(sim, false),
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
  tool.close()
})

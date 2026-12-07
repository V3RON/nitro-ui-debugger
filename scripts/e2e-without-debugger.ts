// An app built without the debugger (SPEC §8.2, §13): the example, with the sample module that binds to it
// optionally through the C header, on a simulator and an emulator. It launches, the module finds nothing and
// says nothing, and the process is alive 10 s later.
//
//   bun scripts/e2e-without-debugger.ts [--ios | --android] [--skip-build] [--avd Pixel_8]
//
// For the run only it takes the debugger out of apps/example: from `app.json` `modules` and `package.json`
// (the CLI links every direct dependency with a native module, listed or not), then `bun install`, and with it
// the bundler plugin, the fixture, which an app without the debugger has no use for, and the two sample
// libraries that peer-depend on the debugger (SampleSwiftKotlin and SampleJs). At the end the files and
// bun.lock are put back and `bun install --frozen-lockfile` confirms it; copies are kept in
// apps/example/.nitro/e2e/without-debugger should the run be killed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'

import {
  app,
  appId,
  artifact,
  bootSimulator,
  buildAndroid,
  buildIOS,
  cache,
  check,
  createSimulator,
  debuggerSymbolsIn,
  defer,
  devServerPort,
  DevServer,
  Emulator,
  expect,
  filesHolding,
  filesUnder,
  hubPort,
  installIOS,
  isAlive,
  launchIOS,
  listeners,
  log,
  machOFiles,
  main,
  repo,
  requireArtifact,
  requireFreePorts,
  run,
  section,
  skip,
  symbols,
  terminateIOS,
  unzipApk,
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

const jsMarkers = ['DeviceCheck.echo', 'SampleJs.ping', '__nitroUIDebuggerSession', 'the debugger did not start']
/** What the module logs when it finds the debugger; the control for reading the logs. */
const registered = 'registered the Sample domain with the debugger'

async function removeDebugger(): Promise<void> {
  const backups = join(cache, 'without-debugger')
  mkdirSync(backups, { recursive: true })
  // Clean-ups run last first: the files go back, then the install and the generated wrappers follow them.
  defer('regenerate the native wrappers', () => run(['bunx', 'nitro-ui', 'prepare'], { cwd: app }))
  defer('bun install --frozen-lockfile', () => run(['bun', 'install', '--frozen-lockfile'], { cwd: repo }))
  /** Puts `path` back at the end as it is now. */
  const keep = (path: string) => {
    const original = readFileSync(path, 'utf8')
    const name = relative(repo, path)
    writeFileSync(join(backups, name.replaceAll('/', '_')), original)
    defer(`put ${name} back`, () => writeFileSync(path, original))
    return original
  }
  const edit = (file: string, change: (text: string) => string) => {
    const path = join(app, file)
    const original = keep(path)
    const changed = change(original)
    expect(changed !== original, `${file}: nothing to take out`)
    writeFileSync(path, changed)
  }
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
  keep(join(repo, 'bun.lock'))
  edit('app.json', (text) => {
    const config = JSON.parse(text) as { modules: string[]; bundler?: unknown }
    const removed = ['node_modules/nitro-ui-debugger', 'Modules/SampleSwiftKotlin']
    config.modules = config.modules.filter((module) => !removed.includes(module))
    delete config.bundler
    return json(config)
  })
  edit('package.json', (text) => {
    const manifest = JSON.parse(text) as { dependencies: Record<string, string> }
    for (const name of ['nitro-ui-debugger', 'app-sampleswiftkotlin', 'app-samplejs']) delete manifest.dependencies[name]
    return json(manifest)
  })
  // Every line that loads the fixture or one of the two libraries.
  edit('src/index.tsx', (text) => {
    const loads = /debug\/fixture'\)|app-samplejs\/debug|app-sampleswiftkotlin|SampleSwiftKotlin\(\)/
    return text
      .split('\n')
      .filter((line) => !loads.test(line))
      .join('\n')
  })
  await run(['bun', 'install'], { cwd: repo })
  const linked = join(app, 'node_modules/nitro-ui-debugger')
  log(`bun install ran without the dependency; ${relative(repo, linked)} ${existsSync(linked) ? 'is still' : 'is not'} there`)
}

async function checkBuild(platform: string, files: string[], directory: string, sample: string, isAndroid: boolean) {
  await check(`${platform}: the build has the sample module and nothing of the debugger`, async () => {
    const listing = await symbols(files, isAndroid)
    expect(listing.includes(sample), `no ${sample}: the sample module is not in the build`)
    expect(!listing.includes('HybridDebugSession'), "the debugger module's HybridObject is in the build")
    expect(!listing.includes('SampleSwiftKotlin'), 'the sample that needs the debugger is in the build')
    const found = debuggerSymbolsIn(listing)
    expect(found.length === 0, `found ${found.join('; ')}`)
    const js = await filesHolding(filesUnder(directory), jsMarkers)
    const held = jsMarkers.filter((marker) => js.get(marker)!.length > 0)
    expect(held.length === 0, `the embedded JS has ${held.join(', ')}`)
    return `${sample} is linked; no debugger symbol, module or JS`
  })
}

async function iosRun(sim: Simulator, bare: string) {
  section('iOS without the debugger')
  await checkBuild('iOS', await machOFiles(bare), bare, 'third_party_sample_bind', false)
  await bootSimulator(sim)
  const executable = (await run(['plutil', '-extract', 'CFBundleExecutable', 'raw', join(bare, 'Info.plist')])).trim()
  const logs = async (pid: number) => {
    const predicate = `processID == ${pid} AND (process == "${executable}")`
    const out = await run([
      ...['xcrun', 'simctl', 'spawn', sim.udid, 'log', 'show', '--style', 'compact', '--info', '--debug'],
      ...['--last', '2m', '--predicate', predicate],
    ])
    return out.split('\n')
  }

  const withDebugger = artifact('ios', 'debug')
  if (existsSync(withDebugger)) {
    await installIOS(sim, withDebugger)
    await check('iOS control: with the debugger, the same log query sees the module register', async () => {
      const pid = await launchIOS(sim, false)
      await Bun.sleep(5000)
      const line = (await logs(pid)).find((entry) => entry.includes(registered))
      expect(line, 'no registration line')
      return `"${registered}"`
    })
    await terminateIOS(sim)
    // The dev launcher's and the debugger's saved URLs go with the app.
    await run(['xcrun', 'simctl', 'uninstall', sim.udid, appId])
  } else skip('iOS control: no Debug app with the debugger kept')

  await installIOS(sim, bare)
  await check('iOS: the app launches, the module says nothing, and it is alive after 10 s', async () => {
    const pid = await launchIOS(sim, true)
    await Bun.sleep(10_000)
    expect(isAlive(pid), 'the app is not running 10 s after launch')
    expect((await listeners(hubPort)).length === 0, 'something listens on the hub port')
    const lines = await logs(pid)
    expect(lines.length > 5, `the log query returned only ${lines.length} lines`)
    const bad = lines.find((line) =>
      /ThirdPartySample:|nitro_debug|nitro-ui-debugger|NitroDebugger|Terminating app|Fatal error|Symbol not found/.test(
        line,
      ),
    )
    expect(!bad, `log: ${bad}`)
    return `pid ${pid} alive, ${lines.length} log lines, none about the sample, the debugger or a crash`
  })
  await run(['xcrun', 'simctl', 'io', sim.udid, 'screenshot', join(cache, 'ios-without-debugger.png')])
  await terminateIOS(sim)
}

async function androidRun(bare: string) {
  section('Android without the debugger')
  const contents = await unzipApk(bare)
  await checkBuild(
    'Android',
    [join(contents, 'lib/arm64-v8a/libNitroUIRuntime.so')],
    contents,
    'ThirdPartySampleStartup_nativeBind',
    true,
  )
  const emulator = await Emulator.start(flags.avd)
  await emulator.reverse(devServerPort)
  const logs = async (pid: number) => (await emulator.adb('logcat', '-d', `--pid=${pid}`)).split('\n')

  const withDebugger = artifact('android', 'debug')
  if (existsSync(withDebugger)) {
    await emulator.install(withDebugger)
    await check('Android control: with the debugger, the same logcat query sees the module register', async () => {
      const pid = await emulator.launch(false)
      await Bun.sleep(5000)
      expect((await logs(pid)).some((line) => line.includes(registered)), 'no registration line')
      return `"${registered}"`
    })
    await emulator.stop()
    await emulator.adb('uninstall', appId)
  } else skip('Android control: no Debug app with the debugger kept')

  await emulator.install(bare)
  await emulator.adb('logcat', '-c')
  await check('Android: the app launches, no UnsatisfiedLinkError, and it is alive after 10 s', async () => {
    const pid = await emulator.launch(true)
    await Bun.sleep(10_000)
    expect((await emulator.pid()) === pid, 'the app is not running 10 s after launch')
    expect((await listeners(hubPort)).length === 0, 'something listens on the hub port')
    const lines = await logs(pid)
    expect(lines.length > 5, `logcat returned only ${lines.length} lines`)
    const all = (await emulator.adb('logcat', '-d')).split('\n')
    const bad = all.find((line) =>
      /UnsatisfiedLinkError|ThirdPartySample:|nitro-ui-debugger|NitroDebugger|FATAL EXCEPTION/.test(line),
    )
    expect(!bad, `logcat: ${bad}`)
    return `pid ${pid} alive, ${all.length} logcat lines, no UnsatisfiedLinkError and nothing from the sample`
  })
  const shot = Bun.spawn(['adb', '-s', emulator.serial, 'exec-out', 'screencap', '-p'], { stdout: 'pipe' })
  await Bun.write(join(cache, 'android-without-debugger.png'), await new Response(shot.stdout).arrayBuffer())
}

await main(async () => {
  await requireFreePorts(devServerPort, hubPort)

  section('setup')
  const sim = ios ? await createSimulator('Debug-E2E-A') : undefined
  await removeDebugger()
  const iosBare = !sim
    ? ''
    : flags['skip-build']
      ? await requireArtifact(artifact('ios', 'bare'))
      : await buildIOS('bare', sim.udid)
  const apk = !android
    ? ''
    : flags['skip-build']
      ? await requireArtifact(artifact('android', 'bare'))
      : await buildAndroid('bare')

  // Without the plugin, this dev server serves the app and starts no hub.
  await DevServer.start()
  if (sim) await iosRun(sim, iosBare)
  if (android) await androidRun(apk)
})

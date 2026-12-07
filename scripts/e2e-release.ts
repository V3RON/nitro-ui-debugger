// The Release gate (SPEC §9) on a simulator and an emulator: nothing of the debugger in the native code or in
// the JS, and a Release app that connects to nothing while a hub's port listens.
//
//   bun scripts/e2e-release.ts [--ios | --android] [--skip-build] [--no-controls] [--avd Pixel_8]
//
// With the Debug apps scripts/e2e.ts kept in apps/example/.nitro/e2e, every check also has a control: the same
// search finds the debugger in the Debug build, and the Debug app connects to the same port with the same
// saved hub URL, which the Release app then inherits and ignores.
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'

import {
  appId,
  artifact,
  bootSimulator,
  buildAndroid,
  buildIOS,
  cache,
  check,
  createSimulator,
  debuggerSymbols,
  debuggerSymbolsIn,
  defer,
  Emulator,
  expect,
  fail,
  filesHolding,
  filesUnder,
  hubPort,
  installIOS,
  isAlive,
  launchIOS,
  log,
  machOFiles,
  main,
  repo,
  requireArtifact,
  requireFreePorts,
  run,
  section,
  sh,
  skip,
  symbols,
  terminateIOS,
  unzipApk,
  waitFor,
  app,
  type Simulator,
} from './e2e-lib'

const { values: flags } = parseArgs({
  options: {
    ios: { type: 'boolean', default: false },
    android: { type: 'boolean', default: false },
    'skip-build': { type: 'boolean', default: false },
    // Without it, a missing Debug build fails the gate: a check whose control didn't run proves nothing.
    'no-controls': { type: 'boolean', default: false },
    avd: { type: 'string', default: 'Pixel_8' },
  },
})
const noControl = (what: string) =>
  flags['no-controls'] ? skip(what) : fail(what, 'run scripts/e2e.ts first to keep the Debug builds, or pass --no-controls')
const ios = flags.ios || !flags.android
const android = flags.android || !flags.ios

/** Strings of the agent, the facade, the example's fixture and the JS sample, which no other code has. */
const jsMarkers = [
  'DeviceCheck.echo',
  'DeviceCheck.blob',
  'SampleJs.ping',
  '__nitroUIDebuggerSession',
  'the debugger did not start',
  'could not connect to the hub',
]
/** A string of the app itself, so an empty result means absent and not unreadable. */
const appMarker = 'Edit src/App.tsx to get started'
const savedURL = `ws://localhost:${hubPort}/device`
const unstripped = join(cache, 'android-release-unstripped.so')

let listening: { connections: number } | undefined

/** Counts TCP connections to the hub's port, in place of a hub. */
function hubPortListener() {
  if (listening) {
    listening.connections = 0
    return listening
  }
  const seen = { connections: 0 }
  const server = Bun.listen({
    hostname: '::',
    port: hubPort,
    socket: {
      open(socket) {
        seen.connections++
        socket.end()
      },
      data() {},
    },
  })
  defer('close the listener on the hub port', () => server.stop(true))
  return (listening = seen)
}

async function checkSymbols(platform: string, files: string[], debugFiles: string[] | undefined, isAndroid: boolean) {
  await check(`${platform} Release: no C ABI, socket or core symbol in the native code`, async () => {
    const listing = await symbols(files, isAndroid)
    expect(listing.includes('HybridDebugSession'), 'the symbol list lacks the HybridObject, so it proves nothing')
    const found = debuggerSymbolsIn(listing)
    expect(found.length === 0, `found ${found.join('; ')}`)
    const names = files.map((file) => file.split('/').at(-1))
    return `${listing.split('\n').length} symbols of ${names.join(', ')}; only the empty HybridObject`
  })
  if (!debugFiles) return noControl(`${platform} control: no Debug build kept to search`)
  await check(`${platform} control: the same search finds them in the Debug build`, async () => {
    const found = debuggerSymbolsIn(await symbols(debugFiles, isAndroid))
    // Every pattern that applies to this platform must find something, or it could have gone stale.
    // On iOS yyjson is best-effort: the Debug binary lists no yyjson symbol, so only core, C ABI and socket have a control.
    const needed = debuggerSymbols
      .map(([what]) => what)
      .filter((what) => !(isAndroid ? ['iOS socket or loader'] : ['Android JNI', 'yyjson']).includes(what))
    const missing = needed.filter((what) => !found.some((entry) => entry.startsWith(`${what} (`)))
    expect(missing.length === 0, `no match for ${missing.join(', ')}; found ${found.join('; ') || 'nothing'}`)
    return found.map((entry) => entry.split(' (')[0]).join(', ')
  })
}

async function checkJS(platform: string, directory: string, debugDirectory: string | undefined) {
  await check(`${platform} Release: no agent and no fixture in the app's files`, async () => {
    const files = filesUnder(directory)
    const found = await filesHolding(files, [appMarker, ...jsMarkers])
    const holders = found.get(appMarker)!
    expect(holders.length > 0, `no file holds "${appMarker}", so the JS was not searched`)
    for (const marker of jsMarkers) {
      const where = found.get(marker)!.map((file) => relative(directory, file))
      expect(where.length === 0, `"${marker}" is in ${where.join(', ')}`)
    }
    const where = holders.map((file) => relative(directory, file)).join(', ')
    return `${files.length} files searched (the app's JS is in ${where}), none of ${jsMarkers.length} markers`
  })
  if (!debugDirectory) return noControl(`${platform} control: no Debug build kept to search`)
  await check(`${platform} control: the same search finds them in the Debug build`, async () => {
    const found = await filesHolding(filesUnder(debugDirectory), jsMarkers)
    const missing = jsMarkers.filter((marker) => found.get(marker)!.length === 0)
    expect(missing.length === 0, `not found: ${missing.join(', ')}`)
    return `all ${jsMarkers.length} markers`
  })
}

async function preferences(sim: Simulator): Promise<string> {
  const container = (await run(['xcrun', 'simctl', 'get_app_container', sim.udid, appId, 'data'])).trim()
  mkdirSync(join(container, 'Library/Preferences'), { recursive: true })
  return join(container, 'Library/Preferences', `${appId}.plist`)
}

async function iosGate(sim: Simulator, release: string, debug: string | undefined) {
  section('iOS Release')
  await checkSymbols('iOS', await machOFiles(release), debug ? await machOFiles(debug) : undefined, false)
  await checkJS('iOS', release, debug)

  await bootSimulator(sim)
  const listener = hubPortListener()
  if (debug) {
    await installIOS(sim, debug)
    const plist = await preferences(sim)
    if (!existsSync(plist)) await run(['plutil', '-create', 'xml1', plist])
    await run(['plutil', '-replace', 'NitroDebuggerHubURL', '-string', savedURL, plist])
    await check('iOS control: the Debug app connects to the saved hub URL', async () => {
      await launchIOS(sim, false)
      await waitFor('a connection', () => listener.connections > 0, 30_000)
      return `${listener.connections} connection(s) to ${hubPort}`
    })
    await terminateIOS(sim)
  } else noControl('iOS control: no Debug app kept to connect with')
  await installIOS(sim, release)
  await Bun.sleep(500)
  listener.connections = 0
  await check('iOS Release: the app runs and makes no connection to the listening hub port', async () => {
    const pid = await launchIOS(sim, false)
    await Bun.sleep(10_000)
    expect(isAlive(pid), 'the app is not running 10 s after launch')
    expect(listener.connections === 0, `${listener.connections} connection(s) to ${hubPort}`)
    if (!debug) return 'alive after 10 s, no connection'
    const kept = (await run(['plutil', '-extract', 'NitroDebuggerHubURL', 'raw', await preferences(sim)])).trim()
    expect(kept === savedURL, `the saved URL did not survive the install: ${kept}`)
    return `alive after 10 s, no connection, with ${kept} still saved`
  })
  await run(['xcrun', 'simctl', 'io', sim.udid, 'screenshot', join(cache, 'ios-release.png')])
  await terminateIOS(sim)
}

async function androidGate(release: string, debug: string | undefined) {
  section('Android Release')
  const contents = await unzipApk(release)
  const debugContents = debug ? await unzipApk(debug) : undefined
  const library = 'lib/arm64-v8a/libNitroUIRuntime.so'
  // The APK's library is stripped to its dynamic symbols; the unstripped one the build made has all of them.
  await checkSymbols(
    'Android',
    [join(contents, library), await requireArtifact(unstripped)],
    debugContents ? [join(debugContents, library)] : undefined,
    true,
  )
  await checkJS('Android', contents, debugContents)

  const listener = hubPortListener()
  const emulator = await Emulator.start(flags.avd)
  // No dev server runs, so no plugin reverses the port; without this the check would prove nothing.
  await emulator.reverse(hubPort)
  const prefs = 'shared_prefs/nitro-ui-debugger.xml'
  if (debug) {
    await emulator.install(debug)
    const local = join(cache, 'hub-url.xml')
    await Bun.write(local, `<map><string name="hubUrl">${savedURL}</string></map>\n`)
    await emulator.adb('push', local, '/data/local/tmp/hub-url.xml')
    await emulator.shell(`run-as ${appId} sh -c 'mkdir -p shared_prefs && cp /data/local/tmp/hub-url.xml ${prefs}'`)
    await check('Android control: the Debug app connects to the saved hub URL', async () => {
      await emulator.launch(false)
      await waitFor('a connection', () => listener.connections > 0, 30_000)
      return `${listener.connections} connection(s) to ${hubPort}`
    })
    await emulator.stop()
  } else noControl('Android control: no Debug app kept to connect with')
  await emulator.install(release)
  await Bun.sleep(500)
  listener.connections = 0
  await emulator.adb('logcat', '-c')
  await check('Android Release: the app runs and makes no connection to the listening hub port', async () => {
    const pid = await emulator.launch(false)
    await Bun.sleep(10_000)
    expect((await emulator.pid()) === pid, 'the app is not running 10 s after launch')
    expect(listener.connections === 0, `${listener.connections} connection(s) to ${hubPort}`)
    const lines = (await emulator.adb('logcat', '-d')).split('\n')
    const bad = lines.find((line) =>
      /UnsatisfiedLinkError|NitroDebugger|ThirdPartySample:|FATAL EXCEPTION/.test(line),
    )
    expect(!bad, `logcat: ${bad}`)
    const shot = Bun.spawn(['adb', '-s', emulator.serial, 'exec-out', 'screencap', '-p'], { stdout: 'pipe' })
    await Bun.write(join(cache, 'android-release.png'), await new Response(shot.stdout).arrayBuffer())
    return `alive after 10 s, no connection, nothing from the debugger or the sample in ${lines.length} logcat lines`
  })
  if (debug) {
    await emulator.install(debug)
    await check('Android control: the saved URL survived the Release install', async () => {
      const kept = await emulator.shell(`run-as ${appId} cat ${prefs}`)
      expect(kept.includes(savedURL), `the preferences hold ${kept}`)
      return savedURL
    })
  }
  await sh(['adb', '-s', emulator.serial, 'shell', 'rm', '-f', '/data/local/tmp/hub-url.xml'])
}

await main(async () => {
  await requireFreePorts(hubPort)
  const kept = (platform: 'ios' | 'android') => {
    const path = artifact(platform, 'debug')
    return existsSync(path) ? path : undefined
  }

  section('setup')
  const sim = ios ? await createSimulator('Debug-E2E-A') : undefined
  const iosRelease = !sim
    ? ''
    : flags['skip-build']
      ? await requireArtifact(artifact('ios', 'release'))
      : await buildIOS('release', sim.udid)
  const apk = !android
    ? ''
    : flags['skip-build']
      ? await requireArtifact(artifact('android', 'release'))
      : await buildAndroid('release', async () => {
          // The largest copy the build left is the one with its symbol table.
          const found = filesUnder(join(app, '.nitro/android'))
            .concat(existsSync(join(app, 'android/app/build')) ? filesUnder(join(app, 'android/app/build')) : [])
            .filter((file) => file.endsWith('arm64-v8a/libNitroUIRuntime.so'))
            .sort((a, b) => Bun.file(b).size - Bun.file(a).size)
          expect(found[0], 'the build left no libNitroUIRuntime.so')
          rmSync(unstripped, { force: true })
          await Bun.write(unstripped, Bun.file(found[0]))
          log(`kept ${relative(repo, found[0])} (${Bun.file(found[0]).size} bytes)`)
        })

  if (sim) await iosGate(sim, iosRelease, kept('ios'))
  if (android) await androidGate(apk, kept('android'))
})

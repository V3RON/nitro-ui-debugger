// What the end-to-end scripts share: reporting and clean-up, this machine's simulators and emulator, native
// builds, the dev server under a pty, and a tool connection to the hub. No dependencies beyond Bun.
import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, mkdirSync, readdirSync, rmSync, statfsSync, appendFileSync } from 'node:fs'
import { cp, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'

export const repo = resolve(import.meta.dir, '..')
export const app = join(repo, 'apps/example')
/** Build artifacts kept for `--skip-build` and the checks' logs. Git ignores `.nitro/`. */
export const cache = join(app, '.nitro/e2e')
export const hubLog = join(app, '.nitro/debugger-hub.log')
export const appId = 'com.example.example'
export const devServerPort = 8081
export const hubPort = 9230
const MIN_FREE_GB = 8

mkdirSync(cache, { recursive: true })

// Reporting and clean-up

let failures = 0
const stamp = () => new Date().toISOString().slice(11, 23)
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 600)

export const log = (text: string) => console.log(`${stamp()} ${text}`)
export const section = (title: string) => console.log(`\n== ${title}`)
export const pass = (what: string) => console.log(`${stamp()} ok   ${what}`)
export const skip = (what: string) => console.log(`${stamp()} skip ${what}`)
export function fail(what: string, reason: unknown): void {
  failures++
  const text = reason instanceof Error ? reason.message : String(reason)
  console.log(`${stamp()} FAIL ${what}: ${oneLine(text)}`)
}

export class Failure extends Error {}

export function expect(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Failure(reason)
}

/** One assertion: `body` returns what it saw, or throws why not. Later assertions still run. */
export async function check(what: string, body: () => Promise<string | void> | string | void): Promise<boolean> {
  try {
    const detail = await body()
    pass(detail ? `${what}: ${detail}` : what)
    return true
  } catch (error) {
    fail(what, error)
    return false
  }
}

const cleanups: { what: string; task: () => unknown }[] = []
let cleaning: Promise<void> | undefined
// Clean-ups registered after the clean-up started (the body still running after a signal); awaited before exit.
const late: Promise<void>[] = []

// Marks the clean-up's own work, which may still run commands after the body has been stopped.
const inCleanUp = new AsyncLocalStorage<true>()

async function cleanOne(what: string, task: () => unknown): Promise<void> {
  try {
    await inCleanUp.run(true, task)
    log(`done: ${what}`)
  } catch (error) {
    fail(`clean-up: ${what}`, error)
  }
}

export const defer = (what: string, task: () => unknown) => {
  if (cleaning) late.push(cleanOne(what, task))
  else cleanups.push({ what, task })
}

/** Throws in the body once the clean-up has started, so a body still running after a signal starts nothing new. */
export function expectRunning(): void {
  if (cleaning && !inCleanUp.getStore()) throw new Failure('stopped: the clean-up has started')
}

function cleanUp(): Promise<void> {
  return (cleaning ??= (async () => {
    section('clean-up')
    for (const { what, task } of cleanups.splice(0).reverse()) await cleanOne(what, task)
  })()).then(async () => {
    await Promise.all(late)
  })
}

/** Runs a script: whatever happens, its clean-up runs, and it exits non-zero after any failure. */
export async function main(body: () => Promise<void>): Promise<never> {
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const) {
    process.on(signal, () => {
      fail('run', `interrupted by ${signal}`)
      void cleanUp().then(() => process.exit(code))
    })
  }
  log(`free disk: ${freeGB().toFixed(1)} GB`)
  try {
    await body()
  } catch (error) {
    fail('run', error)
    if (!(error instanceof Failure) && error instanceof Error) console.log(error.stack)
  }
  await cleanUp()
  log(`free disk: ${freeGB().toFixed(1)} GB`)
  console.log(failures === 0 ? '\nPASSED' : `\nFAILED: ${failures} failure(s)`)
  process.exit(failures === 0 ? 0 : 1)
}

// Processes

export type Output = { code: number; stdout: string; stderr: string }

export async function sh(command: string[], options: { cwd?: string; env?: Record<string, string> } = {}): Promise<Output> {
  expectRunning()
  const child = Bun.spawn(command, {
    cwd: options.cwd ?? repo,
    env: { ...process.env, ...options.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, stdout, stderr }
}

/** `sh` that must succeed; returns stdout. */
export async function run(command: string[], options: Parameters<typeof sh>[1] = {}): Promise<string> {
  const { code, stdout, stderr } = await sh(command, options)
  expect(code === 0, `${command.join(' ')} exited ${code}: ${(stderr || stdout).slice(-800)}`)
  return stdout
}

export async function waitFor<T>(
  what: string,
  poll: () => Promise<T | undefined | false> | T | undefined | false,
  timeoutMs: number,
  everyMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    expectRunning()
    const value = await poll()
    if (value !== undefined && value !== false) return value
    expect(Date.now() < deadline, `timed out after ${timeoutMs / 1000} s waiting for ${what}`)
    await Bun.sleep(everyMs)
  }
}

export const listeners = async (port: number) =>
  (await sh(['lsof', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])).stdout.split('\n').filter(Boolean)

export async function requireFreePorts(...ports: number[]): Promise<void> {
  for (const port of ports) {
    const pids = await listeners(port)
    expect(pids.length === 0, `port ${port} is taken by pid ${pids.join(', ')}; stop that server first`)
  }
}

// Disk and native builds

export function freeGB(): number {
  const { bavail, bsize } = statfsSync(homedir())
  return (bavail * bsize) / 1024 ** 3
}

const buildOutputs = ['.nitro/build', '.nitro/android', 'android/app/build', 'android/build', 'android/app/.cxx']

export function deleteBuildOutputs(): void {
  for (const path of buildOutputs) rmSync(join(app, path), { recursive: true, force: true })
}

export type Variant = 'debug' | 'release' | 'bare'
export const artifact = (platform: 'ios' | 'android', variant: Variant) =>
  join(cache, platform === 'ios' ? `ios-${variant}.app` : `android-${variant}.apk`)

async function nativeBuild(command: string[], logName: string): Promise<void> {
  const free = freeGB()
  log(`free disk before the build: ${free.toFixed(1)} GB`)
  expect(free >= MIN_FREE_GB, `only ${free.toFixed(1)} GB free; a native build needs ${MIN_FREE_GB} GB`)
  const logFile = join(cache, logName)
  log(`${command.join(' ')} (log: ${relative(repo, logFile)})`)
  const started = Date.now()
  expectRunning()
  const child = Bun.spawn(command, {
    cwd: app,
    // A single-use Gradle daemon, so no process outlives the build.
    env: { ...process.env, GRADLE_OPTS: '-Dorg.gradle.daemon=false' },
    stdin: 'ignore',
    stdout: Bun.file(logFile),
    stderr: Bun.file(`${logFile}.err`),
  })
  const code = await child.exited
  const tail = async (file: string) => (await readFile(file, 'utf8').catch(() => '')).slice(-1500)
  expect(code === 0, `the build exited ${code}: ${await tail(`${logFile}.err`)} ${await tail(logFile)}`)
  log(`built in ${Math.round((Date.now() - started) / 1000)} s, free disk ${freeGB().toFixed(1)} GB`)
}

/** Builds the example for a simulator, keeps the `.app` in the cache and deletes the build output. */
export async function buildIOS(variant: Variant, udid: string): Promise<string> {
  const release = variant === 'release'
  deleteBuildOutputs()
  defer('delete the iOS build output', deleteBuildOutputs)
  await nativeBuild(
    ['bunx', 'nitro-ui', 'ios', '--build-only', '--device', udid, ...(release ? ['--release'] : [])],
    `build-ios-${variant}.log`,
  )
  const products = join(app, '.nitro/build/Build/Products', `${release ? 'Release' : 'Debug'}-iphonesimulator`)
  const name = readdirSync(products).find((entry) => entry.endsWith('.app'))
  expect(name, `no .app in ${relative(repo, products)}`)
  const kept = artifact('ios', variant)
  rmSync(kept, { recursive: true, force: true })
  await cp(join(products, name), kept, { recursive: true, verbatimSymlinks: true })
  deleteBuildOutputs()
  return kept
}

/** Builds the arm64 APK and keeps it. `inspect` runs while the build output is still there. */
export async function buildAndroid(variant: Variant, inspect?: () => Promise<void>): Promise<string> {
  const release = variant === 'release'
  deleteBuildOutputs()
  defer('delete the Android build output', deleteBuildOutputs)
  await nativeBuild(
    ['bunx', 'nitro-ui', 'android', '--build-only', '--abi', 'arm64-v8a', ...(release ? ['--release'] : [])],
    `build-android-${variant}.log`,
  )
  const metadata = join(app, '.nitro/android/apks', `${release ? 'release' : 'debug'}.json`)
  const { elements } = JSON.parse(await readFile(metadata, 'utf8')) as { elements: { outputFile: string }[] }
  const apk = elements[0]?.outputFile
  expect(apk && existsSync(apk), `the build recorded no APK in ${relative(repo, metadata)}`)
  const kept = artifact('android', variant)
  await cp(apk, kept)
  await inspect?.()
  deleteBuildOutputs()
  return kept
}

export async function requireArtifact(path: string): Promise<string> {
  expect(existsSync(path), `--skip-build: there is no ${relative(repo, path)}; run once without --skip-build`)
  const { mtime } = await stat(path)
  log(`using ${relative(repo, path)}, built ${mtime.toISOString()}`)
  return path
}

// iOS simulators: only ones this run creates

export type Simulator = { name: string; udid: string; pid?: number | undefined }

async function newestRuntime(deviceType: string): Promise<string> {
  const { runtimes } = JSON.parse(await run(['xcrun', 'simctl', 'list', 'runtimes', '-j'])) as {
    runtimes: { identifier: string; version: string; isAvailable: boolean; supportedDeviceTypes: { identifier: string }[] }[]
  }
  const usable = runtimes
    .filter((r) => r.isAvailable && /SimRuntime\.iOS-\d+-\d+$/.test(r.identifier))
    .filter((r) => r.supportedDeviceTypes.some((type) => type.identifier === deviceType))
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
  expect(usable[0], `no iOS runtime supports ${deviceType}`)
  return usable[0].identifier
}

export async function createSimulator(name: string): Promise<Simulator> {
  const { devices } = JSON.parse(await run(['xcrun', 'simctl', 'list', 'devices', '-j'])) as {
    devices: Record<string, { name: string; udid: string }[]>
  }
  const taken = Object.values(devices).flat().find((device) => device.name === name)
  // why: a simulator this run did not create is never touched, whatever its name.
  expect(!taken, `a simulator named ${name} already exists (${taken?.udid}); delete it if it is a leftover`)
  const type = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro'
  const udid = (await run(['xcrun', 'simctl', 'create', name, type, await newestRuntime(type)])).trim()
  defer(`delete simulator ${name} (${udid})`, async () => {
    await sh(['xcrun', 'simctl', 'shutdown', udid])
    await run(['xcrun', 'simctl', 'delete', udid])
  })
  log(`created simulator ${name} ${udid}`)
  return { name, udid }
}

export async function bootSimulator({ udid }: Simulator): Promise<void> {
  await run(['xcrun', 'simctl', 'boot', udid])
  await run(['xcrun', 'simctl', 'bootstatus', udid, '-b'])
}

export const installIOS = (sim: Simulator, path: string) => run(['xcrun', 'simctl', 'install', sim.udid, path])

/** `devServer`: the URL passed at launch. Without it the app opens the server it remembers. */
export async function launchIOS(sim: Simulator, devServer: boolean): Promise<number> {
  const url = devServer ? ['-NitroUIDevServerURL', `http://localhost:${devServerPort}`] : []
  const out = await run(['xcrun', 'simctl', 'launch', sim.udid, appId, ...url])
  const pid = Number(out.trim().split(/\s+/).at(-1))
  expect(pid > 0, `simctl launch printed no pid: ${out}`)
  sim.pid = pid
  return pid
}

export const terminateIOS = (sim: Simulator) => run(['xcrun', 'simctl', 'terminate', sim.udid, appId])

/** Simulator apps are processes of this Mac. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// The Android emulator: one `-read-only` instance of an existing AVD, which this run starts

const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk')
const adbPath = Bun.which('adb') ?? join(sdk, 'platform-tools/adb')

const adbServer = async () => (await sh(['pgrep', '-f', 'adb .*fork-server'])).stdout.trim().split('\n').join(',')

export class Emulator {
  private constructor(
    readonly avd: string,
    readonly serial: string,
  ) {}

  static async start(avd: string): Promise<Emulator> {
    const attached = (await run([adbPath, 'devices'])).split('\n')
    let port = 5580
    while (attached.some((line) => line.startsWith(`emulator-${port}`)) || (await listeners(port)).length > 0) port += 2
    const emulator = new Emulator(avd, `emulator-${port}`)
    const output = join(cache, 'emulator.log')
    expectRunning()
    const child = Bun.spawn(
      [
        join(sdk, 'emulator/emulator'),
        ...['-avd', avd, '-read-only', '-port', String(port)],
        ...['-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot'],
      ],
      { stdin: 'ignore', stdout: Bun.file(output), stderr: Bun.file(`${output}.err`) },
    )
    defer(`kill ${emulator.serial}`, async () => {
      await sh([adbPath, '-s', emulator.serial, 'emu', 'kill'])
      const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(30_000).then(() => false)])
      if (!exited) child.kill(9)
      await child.exited
    })
    log(`started ${avd} -read-only as ${emulator.serial}`)
    await waitFor(
      `${emulator.serial} to boot`,
      async () => {
        expect(child.exitCode === null, `the emulator exited ${child.exitCode}; see ${relative(repo, output)}`)
        const booted = await sh([adbPath, '-s', emulator.serial, 'shell', 'getprop', 'sys.boot_completed'])
        return booted.stdout.trim() === '1'
      },
      300_000,
      1000,
    )
    await emulator.shell('svc', 'power', 'stayon', 'true')
    // why: another process on this machine can restart the shared adb server, which drops every `adb reverse`
    // connection; say so, so that such a failure is not taken for the debugger's.
    const server = await adbServer()
    defer('look for an adb server restart', async () => {
      const now = await adbServer()
      if (now !== server) log(`note: the adb server restarted during this run (pid ${server} → ${now})`)
    })
    return emulator
  }

  adb(...args: string[]): Promise<string> {
    return run([adbPath, '-s', this.serial, ...args])
  }

  shell(...args: string[]): Promise<string> {
    return this.adb('shell', ...args)
  }

  install(apk: string): Promise<string> {
    return this.adb('install', '-r', apk)
  }

  reverse(port: number): Promise<string> {
    return this.adb('reverse', `tcp:${port}`, `tcp:${port}`)
  }

  async launch(devServer: boolean): Promise<number> {
    const url = devServer ? ['--es', 'NitroUIDevServerURL', `http://localhost:${devServerPort}`] : []
    await this.shell('am', 'start', '-n', `${appId}/.MainActivity`, ...url)
    return waitFor('the app process', () => this.pid(), 20_000)
  }

  async pid(): Promise<number | undefined> {
    const out = await sh([adbPath, '-s', this.serial, 'shell', 'pidof', appId])
    return Number(out.stdout.trim().split(/\s+/)[0]) || undefined
  }

  stop(): Promise<string> {
    return this.shell('am', 'force-stop', appId)
  }
}

// The debugger's native log lines, each stamped with this Mac's clock as it arrives

export class DeviceLog {
  readonly lines: { at: number; text: string }[] = []

  private constructor(command: string[], file: string) {
    expectRunning()
    rmSync(file, { force: true })
    const child = Bun.spawn(command, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
    defer(`stop the log stream into ${relative(repo, file)}`, () => child.kill())
    void (async () => {
      let rest = ''
      for await (const chunk of child.stdout) {
        const parts = (rest + new TextDecoder().decode(chunk)).split('\n')
        rest = parts.pop()!
        for (const text of parts) {
          this.lines.push({ at: Date.now(), text })
          appendFileSync(file, `${new Date().toISOString()} ${text}\n`)
        }
      }
    })()
  }

  static simulator({ name, udid }: Simulator): DeviceLog {
    const predicate = 'subsystem == "nitro-ui-debugger"'
    return new DeviceLog(
      ['xcrun', 'simctl', 'spawn', udid, 'log', 'stream', '--style', 'compact', '--predicate', predicate],
      join(cache, `device-${name}.log`),
    )
  }

  static emulator({ serial }: Emulator): DeviceLog {
    return new DeviceLog([adbPath, '-s', serial, 'logcat', '-T', '1', '-s', 'NitroDebugger'], join(cache, `device-${serial}.log`))
  }

  /** The first line from `since` (ms since the epoch) on that matches. */
  find(pattern: RegExp, since = 0): { at: number; text: string } | undefined {
    return this.lines.find((line) => line.at >= since && pattern.test(line.text))
  }

  line(pattern: RegExp, since: number, what: string, timeoutMs = 20_000): Promise<{ at: number; text: string }> {
    return waitFor(what, () => this.find(pattern, since), timeoutMs, 50)
  }
}

// The dev server, under a pty so `r` and `q` reach it. Its first bundle request starts the hub.

export class DevServer {
  private constructor(
    private readonly child: ReturnType<typeof Bun.spawn>,
    private readonly terminal: Bun.Terminal,
  ) {}

  static async start(): Promise<DevServer> {
    await requireFreePorts(devServerPort, hubPort)
    const output = join(cache, 'dev-server.log')
    appendFileSync(output, `\n--- started ${new Date().toISOString()}\n`)
    const terminal = new Bun.Terminal({
      cols: 200,
      rows: 50,
      data: (_terminal, bytes) => appendFileSync(output, Bun.stripANSI(new TextDecoder().decode(bytes))),
    })
    expectRunning()
    const child = Bun.spawn(['bunx', 'nitro-ui', 'start'], { cwd: app, terminal })
    const server = new DevServer(child, terminal)
    defer('stop the dev server', () => server.stop())
    await waitFor(
      'the dev server on port 8081',
      async () => {
        expect(child.exitCode === null, `the dev server exited ${child.exitCode}; see ${relative(repo, output)}`)
        return (await listeners(devServerPort)).length > 0
      },
      60_000,
    )
    log('dev server started')
    return server
  }

  reload(): void {
    this.terminal.write('r')
  }

  private stopped: Promise<void> | undefined

  stop(): Promise<void> {
    return (this.stopped ??= (async () => {
      const pids = [...(await listeners(devServerPort)), ...(await listeners(hubPort))].map(Number)
      if (this.child.exitCode === null) this.terminal.write('q')
      const exited = await Promise.race([this.child.exited.then(() => true), Bun.sleep(15_000).then(() => false)])
      if (!exited) {
        log('the dev server did not quit; killing it')
        for (const pid of new Set([...pids, this.child.pid])) if (isAlive(pid)) process.kill(pid, 9)
        await this.child.exited
      }
      this.terminal.close()
      await waitFor('ports 8081 and 9230 to close', async () => {
        return (await listeners(devServerPort)).length + (await listeners(hubPort)).length === 0
      }, 15_000)
      log('dev server stopped')
    })())
  }
}

// A tool on the hub's `/tool` endpoint

export type Message = {
  id?: number
  method?: string
  device?: string
  params?: any
  result?: any
  error?: { code: string; message: string }
}

export type DeviceInfo = {
  deviceKey: string
  name: string
  platform: 'ios' | 'android'
  appId: string
  connected: boolean
  model: string
  osVersion: string
  simulatorUdid?: string
  avdName?: string
  domains: { name: string; version: number }[]
}

export class Tool {
  /** every event the hub pushed, in order of arrival */
  readonly events: { at: number; message: Message }[] = []
  /** replies to ids this tool is not waiting for: someone else's, or a second reply */
  readonly strays: Message[] = []
  private readonly pending = new Map<number, (message: Message) => void>()
  private nextId = 1
  private closed = false

  private constructor(private readonly socket: WebSocket) {
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Message
      if (message.id === undefined || message.method !== undefined) {
        this.events.push({ at: performance.now(), message })
        return
      }
      const resolve = this.pending.get(message.id)
      this.pending.delete(message.id)
      if (resolve) resolve(message)
      else this.strays.push(message)
    }
    socket.onclose = () => void (this.closed = true)
  }

  /** Waits for the hub, which the dev server starts only when an app first asks it for a bundle. */
  static async connect(name: string, timeoutMs = 90_000, port = hubPort): Promise<Tool> {
    const tool = await waitFor(
      `the hub on port ${port}`,
      () =>
        new Promise<Tool | undefined>((resolve) => {
          const socket = new WebSocket(`ws://localhost:${port}/tool`)
          socket.onopen = () => resolve(new Tool(socket))
          socket.onerror = () => resolve(undefined)
        }),
      timeoutMs,
      500,
    )
    await tool.result('Hub.hello', { name })
    return tool
  }

  /** The whole response, an error included. */
  call(method: string, params?: unknown, device?: string): Promise<Message> {
    expect(!this.closed, `the hub closed the connection before ${method}`)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Failure(`${method}: no reply from the hub in 15 s`)), 15_000)
      this.pending.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
      this.socket.send(JSON.stringify({ id, method, params, device }))
    })
  }

  async result(method: string, params?: unknown, device?: string): Promise<any> {
    const { result, error } = await this.call(method, params, device)
    expect(!error, `${method}: ${error?.code}: ${error?.message}`)
    return result
  }

  async devices(): Promise<DeviceInfo[]> {
    return ((await this.result('Hub.listDevices')) as DeviceInfo[]).filter((device) => device.connected)
  }

  /** The index in `events` of the first one from `from` on that matches. */
  event(match: (message: Message) => boolean, from: number, what: string, timeoutMs = 60_000): Promise<number> {
    return waitFor(
      what,
      () => {
        const index = this.events.findIndex((entry, i) => i >= from && match(entry.message))
        return index < 0 ? undefined : index
      },
      timeoutMs,
      10,
    )
  }

  close(): void {
    this.closed = true
    this.socket.close()
  }
}

// Reading what a build holds

/** Every regular file under `directory`. */
export function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

/** For each marker, the files that hold its bytes. */
export async function filesHolding(files: string[], markers: string[]): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>(markers.map((marker) => [marker, []]))
  for (const file of files) {
    const bytes = await readFile(file)
    for (const marker of markers) if (bytes.includes(marker)) found.get(marker)!.push(file)
  }
  return found
}

function llvm(tool: string): string {
  const ndks = join(sdk, 'ndk')
  const newest = readdirSync(ndks).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1)!
  const prebuilt = join(ndks, newest, 'toolchains/llvm/prebuilt')
  return join(prebuilt, readdirSync(prebuilt)[0]!, 'bin', tool)
}

/** Demangled symbols of native binaries: defined and referenced. */
export async function symbols(files: string[], android: boolean): Promise<string> {
  let all = ''
  for (const file of files) {
    if (android) {
      all += await run([llvm('llvm-nm'), '-C', '-D', file])
      // A stripped library has only the dynamic table, and says so on stderr.
      all += (await sh([llvm('llvm-nm'), '-C', file])).stdout
    } else {
      const listed = await run(['xcrun', 'nm', file])
      const child = Bun.spawn(['c++filt'], { stdin: new Response(listed), stdout: 'pipe' })
      all += await new Response(child.stdout).text()
    }
  }
  return all
}

export async function machOFiles(appBundle: string): Promise<string[]> {
  const found: string[] = []
  for (const file of filesUnder(appBundle)) {
    const head = new Uint8Array(await Bun.file(file).slice(0, 4).arrayBuffer())
    const magic = Buffer.from(head).toString('hex')
    if (['cffaedfe', 'cafebabe'].includes(magic)) found.push(file)
  }
  expect(found.length > 0, `no Mach-O file in ${relative(repo, appBundle)}`)
  return found
}

export async function unzipApk(apk: string): Promise<string> {
  const directory = `${apk}.contents`
  rmSync(directory, { recursive: true, force: true })
  // R8 gives resources names that differ only in case, which overwrite each other on macOS (-o). The extra
  // file holds every entry's bytes, so a search of the directory still covers all of them.
  await run(['unzip', '-qo', apk, '-d', directory])
  await run(['sh', '-c', 'unzip -p "$1" > "$2"', 'sh', apk, join(directory, 'all-entries.bin')])
  defer(`delete ${relative(repo, directory)}`, () => rmSync(directory, { recursive: true, force: true }))
  return directory
}

/**
 * Native symbols only the debugger has: the C ABI, the core, the link, the transports and the JSON library.
 * `margelo::nitro::app::nitrodebugger` is the HybridObject, which ships in Release and does nothing (§9).
 */
export const debuggerSymbols: [what: string, pattern: RegExp][] = [
  ['nitro_debug_api_v1', /\b_?nitro_debug_api_v1\b/],
  ['core or link', /(?<!app::)\bnitrodebugger::/],
  ['iOS socket or loader', /NitroDebugger(Socket|Loader|Connection)|_OBJC_CLASS_\$_NitroDebugger\w+/],
  ['Android JNI', /Java_com_margelo_nitro_app_nitrodebugger_/],
  ['yyjson', /\bnd_yyjson/],
]

export function debuggerSymbolsIn(listing: string): string[] {
  // The empty HybridObject keeps a `shared_ptr<JsSession>` member in Release, so the standard library's
  // destructor for it is emitted there. It names the class without holding any of its code.
  const emptyMember = /std::__\w+::shared_ptr<nitrodebugger::JsSession>::~shared_ptr/
  const lines = listing.split('\n').filter((line) => !emptyMember.test(line))
  return debuggerSymbols.flatMap(([what, pattern]) => {
    const line = lines.find((candidate) => pattern.test(candidate))
    return line === undefined ? [] : [`${what} (${line.trim().slice(0, 120)})`]
  })
}

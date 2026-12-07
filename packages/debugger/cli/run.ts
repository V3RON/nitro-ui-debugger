// The commands. `index.ts` connects them to the process; tests call `run` with their own `Io`.
import { parseArgs } from 'node:util'
import type { LinkChannel } from 'nitro-ui-debugger-link'
import { DOMAIN_NAME_PATTERN, type DeviceInfo, type EventMessage } from 'nitro-ui-debugger-protocol'

import { BlobFiles, nameFiles } from './blobs'
import { HubClient } from './client'
import { describeDevices, describeDomains, pickDevice, printable, sorted, summary } from './devices'
import { CliError, EXIT, usageError, type ExitCode } from './errors'
import { DEFAULT_CALL_TIMEOUT_S, DEFAULT_URL, HELP, type Command } from './help'

export type Io = {
  /** Writes one line to stdout; resolves once it is written. */
  out(line: string): Promise<void>
  err(line: string): void
  /** Whether stdout is a terminal. If not, output is JSON. */
  isTTY: boolean
  /** Called by `watch` only: resolves when the user stops it. */
  interrupted(): Promise<void>
}

/** How long to wait for the hub itself: to connect, and for its own replies. */
const HUB_TIMEOUT_MS = 10_000
/** Domains whose events every tool gets, with nothing to enable. */
const ALWAYS_SENT = new Set(['Hub', 'Device', 'Target'])

const OPTIONS = {
  url: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  device: { type: 'string' },
  timeout: { type: 'string' },
  out: { type: 'string' },
} as const

const ACCEPTED: Record<Command, (keyof typeof OPTIONS)[]> = {
  devices: [],
  domains: ['device'],
  call: ['device', 'timeout', 'out'],
  watch: ['device', 'out'],
}

type Invocation = {
  command: Command
  args: string[]
  url: string
  json: boolean
  device: string | undefined
  timeout: number
  out: string | undefined
}

const isCommand = (value: string): value is Command => Object.hasOwn(ACCEPTED, value)

function parse(argv: string[], isTTY: boolean): Invocation | { help: string } {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch (error) {
    throw usageError((error as Error).message)
  }
  const { values, positionals } = parsed
  const [command, ...args] = positionals
  if (command === undefined) {
    if (values.help) return { help: HELP[''] }
    throw new CliError(EXIT.failed, HELP[''])
  }
  if (!isCommand(command)) throw usageError(`unknown command "${command}"`)
  if (values.help) return { help: HELP[command] }

  for (const name of ['device', 'timeout', 'out'] as const) {
    if (values[name] === undefined) continue
    if (!ACCEPTED[command].includes(name)) throw usageError(`${command} takes no --${name}`, command)
    if (values[name] === '') throw usageError(`--${name} is empty`, command)
  }
  const max = { devices: 0, domains: 0, call: 2, watch: Infinity }[command]
  if (args.length > max) throw usageError(`too many arguments: ${args.slice(max).join(' ')}`, command)

  const url = values.url ?? DEFAULT_URL
  if (!URL.canParse(url) || !/^wss?:$/.test(new URL(url).protocol)) {
    throw usageError(`--url must be a ws:// or wss:// address, not "${url}"`, command)
  }
  const timeout = values.timeout === undefined ? DEFAULT_CALL_TIMEOUT_S : Number(values.timeout)
  // A timer holds at most 2^31 ms.
  if (!(timeout > 0 && timeout <= 2_000_000)) throw usageError('--timeout takes a number of seconds', command)

  return { command, args, url, json: values.json ?? !isTTY, device: values.device, timeout, out: values.out }
}

/** Rejects with `Timeout: <message>` if `work` takes longer. */
async function within<T>(ms: number, message: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CliError(EXIT.timeout, `Timeout: ${message}`)), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

const askHub = (hub: HubClient, method: string, params?: unknown) =>
  within(HUB_TIMEOUT_MS, `no reply from the hub in ${HUB_TIMEOUT_MS / 1000} s`, hub.request(method, params))

const listDevices = async (hub: HubClient) => (await askHub(hub, 'Hub.listDevices')).result as DeviceInfo[]

async function devices({ command, url, json, device }: Invocation, io: Io): Promise<void> {
  const hub = await HubClient.connect(url, HUB_TIMEOUT_MS)
  try {
    let found = await listDevices(hub)
    if (device !== undefined) found = [pickDevice(found, device)]
    if (command === 'devices') {
      await io.out(json ? JSON.stringify(found.map(summary)) : describeDevices(found))
      return
    }
    const domains = found.map(({ deviceKey, name, domains }) => ({ deviceKey, name, domains: sorted(domains) }))
    await io.out(json ? JSON.stringify(domains) : describeDomains(found))
  } finally {
    await hub.close()
  }
}

function methodArgument(method: string | undefined): { method: string; domain: string; name: string } {
  const dot = method?.indexOf('.') ?? -1
  const domain = method?.slice(0, dot) ?? ''
  if (method === undefined || dot < 0 || dot === method.length - 1 || !DOMAIN_NAME_PATTERN.test(domain)) {
    throw usageError(`call needs a method such as Device.state${method ? `, not "${method}"` : ''}`, 'call')
  }
  return { method, domain, name: method.slice(dot + 1) }
}

function paramsArgument(text: string | undefined): unknown {
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch (error) {
    throw usageError(`the params are not JSON: ${(error as Error).message}`, 'call')
  }
}

async function call({ args, url, json, device, timeout, out }: Invocation, io: Io): Promise<void> {
  const { method, domain, name } = methodArgument(args[0])
  const params = paramsArgument(args[1])
  if (domain === 'Hub' && device !== undefined) throw usageError('Hub.* methods take no --device', 'call')

  const deadline = Date.now() + timeout * 1000
  const hub = await HubClient.connect(url, Math.min(HUB_TIMEOUT_MS, timeout * 1000))
  const send = async () => {
    let key: string | undefined
    if (domain !== 'Hub') {
      key = pickDevice(await listDevices(hub), device).deviceKey
      // The hub forwards this to the device only if no other tool has the domain enabled, and disables it
      // again when the CLI disconnects.
      if (!ALWAYS_SENT.has(domain) && name !== 'enable' && name !== 'disable') {
        await hub.request(`${domain}.enable`, undefined, key)
      }
    }
    const { result, channels } = await hub.request(method, params, key)
    return nameFiles(result ?? null, await new BlobFiles(out).save(method, channels))
  }
  const sending = send()
  try {
    const left = Math.max(1, deadline - Date.now())
    const { payload, unnamed } = await within(left, `no reply to ${method} in ${timeout} s`, sending)
    for (const { file, byteLength } of unnamed) io.err(`saved ${byteLength} bytes to ${file}`)
    await io.out(json ? JSON.stringify(payload) : JSON.stringify(payload, null, 2))
  } finally {
    await hub.close()
    // After a timeout, let a blob that is half written remove its file.
    await sending.catch(() => {})
  }
}

const domainOf = (method: string) => method.slice(0, method.indexOf('.'))

async function watch({ args, url, device, out }: Invocation, io: Io): Promise<void> {
  for (const domain of args) {
    if (!DOMAIN_NAME_PATTERN.test(domain)) throw usageError(`"${domain}" is not a domain name`, 'watch')
  }
  const wanted = new Set(args)
  const toEnable = [...wanted].filter((domain) => !ALWAYS_SENT.has(domain))
  const interrupted = io.interrupted().then(() => 'interrupted' as const)

  const hub = await HubClient.connect(url, HUB_TIMEOUT_MS)
  const files = new BlobFiles(out)
  let key: string | undefined
  let failed: (error: unknown) => void
  const failure = new Promise<never>((_, reject) => (failed = reject))
  /** Events are printed in the order they arrived, though saving the bytes of one takes a while. */
  let printed = Promise.resolve()

  const print = (event: EventMessage, channels: LinkChannel[]) => {
    // Read the bytes as they come, whatever is still being printed.
    const saving = files.save(event.method, channels)
    saving.catch(() => {})
    printed = printed
      .then(async () => {
        const saved = await saving.catch((error: unknown) => {
          // Bytes that never arrived, say from an app that quit: print the event without files and go on.
          if (!(error instanceof CliError) || error.exitCode !== EXIT.protocol) throw error
          io.err(error.message)
          return []
        })
        const { payload, unnamed } = nameFiles(event.params, saved)
        for (const { file, byteLength } of unnamed) io.err(`saved ${byteLength} bytes to ${file}`)
        await io.out(JSON.stringify({ method: event.method, params: payload, device: event.device }))
      })
      .catch((error: unknown) => failed(error))
  }

  hub.onEvent = (event, channels) => {
    const domain = domainOf(event.method)
    const ours = key === undefined || event.device === key
    if (ours && key !== undefined && toEnable.length > 0) {
      if (event.method === 'Hub.deviceRemoved') io.err(`${printable(key)} disconnected; still watching`)
      if (event.method === 'Hub.deviceAdded') io.err(`${printable(key)} connected again`)
    }
    // The hub sends a domain's events only from devices this tool enabled it on, so they need no filter.
    const named = wanted.size === 0 ? ALWAYS_SENT.has(domain) : wanted.has(domain)
    if (named && (ours || !ALWAYS_SENT.has(domain))) print(event, channels)
    else channels.forEach((channel) => channel.abort())
  }

  const start = async () => {
    await askHub(hub, 'Hub.hello', { name: 'nitro-ui-debugger CLI' })
    if (device !== undefined || toEnable.length > 0) key = pickDevice(await listDevices(hub), device).deviceKey
    for (const domain of toEnable) await hub.request(`${domain}.enable`, undefined, key)
    // On stderr, so a script can wait for it before it makes the app do something.
    io.err(`watching ${[...wanted].join(', ') || 'devices and domains'}${key ? ` on ${key}` : ''}`)
    await hub.closed
    await printed
    throw new CliError(EXIT.unreachable, 'the hub closed the connection')
  }

  try {
    // Closing the connection disables what this tool enabled.
    await Promise.race([interrupted, failure, start()])
    await printed
  } finally {
    await hub.close()
  }
}

const COMMANDS: Record<Command, (invocation: Invocation, io: Io) => Promise<void>> = {
  devices,
  domains: devices,
  call,
  watch,
}

/** Runs one command line (without `bun` and the script) and returns its exit code. */
export async function run(argv: string[], io: Io): Promise<ExitCode> {
  try {
    const invocation = parse(argv, io.isTTY)
    if ('help' in invocation) await io.out(invocation.help)
    else await COMMANDS[invocation.command](invocation, io)
    return EXIT.ok
  } catch (error) {
    if (error instanceof CliError) {
      io.err(error.message)
      return error.exitCode
    }
    io.err(error instanceof Error ? (error.stack ?? error.message) : String(error))
    return EXIT.failed
  }
}

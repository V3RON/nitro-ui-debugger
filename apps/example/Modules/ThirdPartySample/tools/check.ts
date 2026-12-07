// Checks a sample library's domain on a running app, as a tool talking to the debugger's hub: `Sample`
// (this module, C header), `SampleSwiftKotlin` or `SampleJs`. It needs only Bun and this repository.
// Run it as the only tool that enables the domain. Exits 1 on the first failure.
import { isDeepStrictEqual, parseArgs } from 'node:util'

const USAGE = `usage: bun tools/check.ts [--domain Sample|SampleSwiftKotlin|SampleJs] [--url ws://127.0.0.1:9230/tool]
                          [--udid <simulatorUdid>] [--avd <avdName>] [--wait <seconds for the device, 30>]`

/** What each sample serves besides `ping`, an unknown method's error and `tick` events. */
const SAMPLES: Record<string, { later?: true; hubTime?: true; blob?: true }> = {
  Sample: { later: true, hubTime: true },
  SampleSwiftKotlin: { later: true, blob: true },
  // A JS handler is synchronous.
  SampleJs: { blob: true },
}

type Message = {
  id?: number
  method?: string
  device?: string
  params?: any
  result?: any
  error?: { code: string; message: string }
}

type Device = {
  deviceKey: string
  name: string
  connected: boolean
  simulatorUdid?: string
  avdName?: string
  domains: { name: string; version: number }[]
}

class Failure extends Error {}

function expect(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Failure(what)
}

class Tool {
  readonly ticks: number[] = []
  /** The device whose ticks are collected. */
  device: string | undefined
  readonly #pending = new Map<number, (message: Message) => void>()
  #nextId = 1

  private constructor(
    readonly socket: WebSocket,
    domain: string,
  ) {
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Message
      if (message.id !== undefined && message.method === undefined) {
        this.#pending.get(message.id)?.(message)
        this.#pending.delete(message.id)
      } else if (message.method === `${domain}.tick` && message.device === this.device) {
        this.ticks.push(message.params?.seq)
      }
    }
  }

  static async connect(url: string, domain: string): Promise<Tool> {
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve()
      socket.onerror = () => reject(new Failure(`cannot connect to the hub at ${url}`))
      socket.onclose = () => reject(new Failure(`the hub at ${url} closed the connection`))
    })
    socket.onclose = () => {
      console.error('FAIL the hub closed the connection')
      process.exit(1)
    }
    return new Tool(socket, domain)
  }

  /** The result of a request; a hub or device error fails the check. */
  async call(method: string, params?: unknown): Promise<any> {
    const { result, error } = await this.send(method, params)
    expect(!error, `${method}: ${error?.code}: ${error?.message}`)
    return result
  }

  /** The whole response. */
  async send(method: string, params?: unknown): Promise<Message> {
    const id = this.#nextId++
    const response = new Promise<Message>((resolve, reject) => {
      // The hub answers `Timeout` after 10 s; this only covers a hub that says nothing.
      const timer = setTimeout(() => reject(new Failure(`${method}: no reply from the hub`)), 15_000)
      this.#pending.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
    })
    const device = method.startsWith('Hub.') ? undefined : this.device
    this.socket.send(JSON.stringify({ id, method, params, device }))
    return response
  }

  /** Waits until `count` ticks have arrived. */
  async waitForTicks(count: number, timeoutMs = 6_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (this.ticks.length < count) {
      expect(Date.now() < deadline, `expected ${count} tick events, got ${this.ticks.length} ticks`)
      await Bun.sleep(20)
    }
  }
}

const describe = (device: Device) =>
  `${device.deviceKey} (${device.name}${device.simulatorUdid ? `, ${device.simulatorUdid}` : ''}${device.avdName ? `, ${device.avdName}` : ''})`

/** The one connected device that matches and announces `domain`, waiting for it to get there. */
async function findDevice(
  tool: Tool,
  domain: string,
  udid: string | undefined,
  avd: string | undefined,
  waitSeconds: number,
) {
  const deadline = Date.now() + waitSeconds * 1000
  while (true) {
    const devices = ((await tool.call('Hub.listDevices')) as Device[]).filter(
      (device) =>
        device.connected &&
        (udid === undefined || device.simulatorUdid === udid) &&
        (avd === undefined || device.avdName === avd),
    )
    const announcing = devices.filter((device) => device.domains.some(({ name }) => name === domain))
    if (announcing.length === 1) return announcing[0]!
    if (Date.now() >= deadline) {
      expect(devices.length > 0, 'no matching device is connected to the hub')
      expect(
        announcing.length > 0,
        `${domain} is not announced by ${devices.map((d) => `${describe(d)}: ${d.domains.map((x) => x.name).join(', ') || 'no domains'}`).join('; ')}`,
      )
      throw new Failure(`several devices announce ${domain}, pick one with --udid or --avd: ${announcing.map(describe).join('; ')}`)
    }
    await Bun.sleep(500)
  }
}

/** `<domain>.blob` answers with one binary channel of bytes counting 0 to 250, read over a link of its own. */
async function checkBlob(url: string, device: string, domain: string): Promise<number> {
  // Only this check needs the link: a plain WebSocket cannot receive a channel.
  const { createLink, SystemClock } = await import('../../../../../packages/link/src/index')
  const { BunClientTransport } = await import('../../../../../packages/link/src/adapters/bun-ws')
  const logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => logger }
  const link = createLink(await BunClientTransport.connect(url), { end: 'worker', clock: new SystemClock(), logger })
  const reply = new Promise<{ message: Message; bytes: Promise<ArrayBuffer> | undefined }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Failure(`${domain}.blob: no reply from the hub`)), 15_000)
    link.onData((text) => {
      const message = JSON.parse(text) as Message & { channels?: string[] }
      if (message.id !== 1 || message.method !== undefined) return
      clearTimeout(timer)
      // A channel has to be accepted inside this handler.
      const [first, ...rest] = (message.channels ?? []).map((id) => link.acceptChannel(id))
      resolve({ message, bytes: first && rest.length === 0 ? new Response(first.readable).arrayBuffer() : undefined })
    })
  })
  await link.write(JSON.stringify({ id: 1, method: `${domain}.blob`, device }))
  const { message, bytes } = await reply
  expect(!message.error, `${domain}.blob: ${message.error?.code}: ${message.error?.message}`)
  expect(bytes && message.result?.data?.channel === 0, `${domain}.blob replied without its one channel`)
  const received = new Uint8Array(await bytes)
  expect(
    received.length > 0 && received.length === message.result.byteLength && received.every((byte, i) => byte === i % 251),
    `${domain}.blob: ${received.length} bytes arrived, not the ${message.result.byteLength} it sent`,
  )
  link.close()
  return received.length
}

async function run(): Promise<void> {
  const { values } = parseArgs({
    options: {
      domain: { type: 'string', default: 'Sample' },
      url: { type: 'string', default: 'ws://127.0.0.1:9230/tool' },
      udid: { type: 'string' },
      avd: { type: 'string' },
      wait: { type: 'string', default: '30' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(USAGE)
  const wait = Number(values.wait)
  expect(Number.isFinite(wait) && wait >= 0, `--wait takes a number of seconds\n${USAGE}`)
  const passed = (what: string) => console.log(`ok   ${what}`)
  const domain = values.domain
  const serves = SAMPLES[domain]
  expect(serves, `--domain is one of ${Object.keys(SAMPLES).join(', ')}\n${USAGE}`)

  const tool = await Tool.connect(values.url, domain)
  await tool.call('Hub.hello', { name: `${domain} check` })
  const device = await findDevice(tool, domain, values.udid, values.avd, wait)
  tool.device = device.deviceKey
  passed(`${domain} is announced by ${describe(device)}`)

  const params = { n: Date.now(), text: 'quote " backslash \\ zażółć 🙂', list: [1, null, true] }
  const ping = await tool.call(`${domain}.ping`, params)
  expect(isDeepStrictEqual(ping, { pong: true, echo: params }), `${domain}.ping replied ${JSON.stringify(ping)}`)
  passed(`${domain}.ping echoes its params`)

  if (serves.later) {
    // A ping sent after `later` must overtake it: the reply comes later, and nothing waits for it.
    const order: string[] = []
    const [later] = await Promise.all([
      tool.call(`${domain}.later`, params).finally(() => order.push('later')),
      tool.call(`${domain}.ping`).finally(() => order.push('ping')),
    ])
    expect(isDeepStrictEqual(later, { later: true, echo: params }), `${domain}.later replied ${JSON.stringify(later)}`)
    expect(order[0] === 'ping', `${domain}.later answered before a ping sent after it`)
    passed(`${domain}.later replies later, and a ping overtakes it`)
  }

  if (serves.hubTime) {
    const time = await tool.call(`${domain}.hubTime`)
    // The hub's clock, give or take another machine's.
    expect(Math.abs(time?.now - Date.now()) < 60_000, `${domain}.hubTime replied ${JSON.stringify(time)}`)
    passed(`${domain}.hubTime has the hub's time, ${time.now}`)
  }

  const { error } = await tool.send(`${domain}.nope`)
  expect(error?.code === 'MethodNotFound', `${domain}.nope answered ${error ? `${error.code}: ${error.message}` : 'a result'}`)
  passed(`${domain}.nope fails with MethodNotFound`)

  if (serves.blob) {
    const length = await checkBlob(values.url, device.deviceKey, domain)
    passed(`${domain}.blob sends ${length} bytes on a binary channel`)
  }

  await tool.call(`${domain}.enable`)
  await tool.waitForTicks(2)
  const [first, second] = tool.ticks as [number, number]
  expect(Number.isInteger(first) && second === first + 1, `${domain}.tick ticks are not numbered in order: ${tool.ticks}`)
  passed(`${domain}.tick arrives while enabled (seq ${first}, ${second})`)

  await tool.call(`${domain}.disable`)
  const received = tool.ticks.length
  await Bun.sleep(3_000)
  expect(tool.ticks.length === received, `${domain}.tick ticks arrived after disable`)
  passed(`no ${domain}.tick for 3 s after disable`)

  // The hub hides events nobody enabled, so ask the numbering whether the module itself stopped.
  const last = tool.ticks[received - 1]!
  await tool.call(`${domain}.enable`)
  await tool.waitForTicks(received + 1)
  const resumed = tool.ticks[received]!
  await tool.call(`${domain}.disable`)
  expect(resumed - last <= 2, `the module kept ticking while disabled: seq went from ${last} to ${resumed}`)
  passed(`the module stopped ticking while disabled (seq ${last}, then ${resumed})`)
}

try {
  await run()
  process.exit(0)
} catch (error) {
  console.error(`FAIL ${error instanceof Failure ? error.message : error instanceof Error ? error.stack : error}`)
  process.exit(1)
}

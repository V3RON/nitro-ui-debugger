// Checks ThirdPartySample's `Sample` domain on a running app, as a tool talking to the debugger's hub.
// It needs only Bun. Run it as the only tool that enables `Sample`. Exits 1 on the first failure.
import { isDeepStrictEqual, parseArgs } from 'node:util'

const USAGE = `usage: bun tools/check.ts [--url ws://127.0.0.1:9230/tool] [--udid <simulatorUdid>]
                          [--avd <avdName>] [--wait <seconds for the device, 30>]`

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

  private constructor(readonly socket: WebSocket) {
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Message
      if (message.id !== undefined && message.method === undefined) {
        this.#pending.get(message.id)?.(message)
        this.#pending.delete(message.id)
      } else if (message.method === 'Sample.tick' && message.device === this.device) {
        this.ticks.push(message.params?.seq)
      }
    }
  }

  static async connect(url: string): Promise<Tool> {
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
    return new Tool(socket)
  }

  /** The result of a request; a hub or device error fails the check. */
  async call(method: string, params?: unknown): Promise<any> {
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
    const { result, error } = await response
    expect(!error, `${method}: ${error?.code}: ${error?.message}`)
    return result
  }

  /** Waits until `count` ticks have arrived. */
  async waitForTicks(count: number, timeoutMs = 6_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (this.ticks.length < count) {
      expect(Date.now() < deadline, `expected ${count} Sample.tick events, got ${this.ticks.length} ticks`)
      await Bun.sleep(20)
    }
  }
}

const describe = (device: Device) =>
  `${device.deviceKey} (${device.name}${device.simulatorUdid ? `, ${device.simulatorUdid}` : ''}${device.avdName ? `, ${device.avdName}` : ''})`

/** The one connected device that matches and announces `Sample`, waiting for it to get there. */
async function findDevice(tool: Tool, udid: string | undefined, avd: string | undefined, waitSeconds: number) {
  const deadline = Date.now() + waitSeconds * 1000
  while (true) {
    const devices = ((await tool.call('Hub.listDevices')) as Device[]).filter(
      (device) =>
        device.connected &&
        (udid === undefined || device.simulatorUdid === udid) &&
        (avd === undefined || device.avdName === avd),
    )
    const announcing = devices.filter((device) => device.domains.some(({ name }) => name === 'Sample'))
    if (announcing.length === 1) return announcing[0]!
    if (Date.now() >= deadline) {
      expect(devices.length > 0, 'no matching device is connected to the hub')
      expect(
        announcing.length > 0,
        `Sample is not announced by ${devices.map((d) => `${describe(d)}: ${d.domains.map((x) => x.name).join(', ') || 'no domains'}`).join('; ')}`,
      )
      throw new Failure(`several devices announce Sample, pick one with --udid or --avd: ${announcing.map(describe).join('; ')}`)
    }
    await Bun.sleep(500)
  }
}

async function run(): Promise<void> {
  const { values } = parseArgs({
    options: {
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

  const tool = await Tool.connect(values.url)
  await tool.call('Hub.hello', { name: 'ThirdPartySample check' })
  const device = await findDevice(tool, values.udid, values.avd, wait)
  tool.device = device.deviceKey
  passed(`Sample is announced by ${describe(device)}`)

  const params = { n: Date.now(), text: 'quote " backslash \\ zażółć 🙂', list: [1, null, true] }
  const ping = await tool.call('Sample.ping', params)
  expect(isDeepStrictEqual(ping, { pong: true, echo: params }), `Sample.ping replied ${JSON.stringify(ping)}`)
  passed('Sample.ping echoes its params')

  // A ping sent after `later` must overtake it: the reply comes later, and nothing waits for it.
  const order: string[] = []
  const [later] = await Promise.all([
    tool.call('Sample.later', params).finally(() => order.push('later')),
    tool.call('Sample.ping').finally(() => order.push('ping')),
  ])
  expect(isDeepStrictEqual(later, { later: true, echo: params }), `Sample.later replied ${JSON.stringify(later)}`)
  expect(order[0] === 'ping', 'Sample.later answered before a ping sent after it')
  passed('Sample.later replies later, and a ping overtakes it')

  const time = await tool.call('Sample.hubTime')
  // The hub's clock, give or take another machine's.
  expect(Math.abs(time?.now - Date.now()) < 60_000, `Sample.hubTime replied ${JSON.stringify(time)}`)
  passed(`Sample.hubTime has the hub's time, ${time.now}`)

  await tool.call('Sample.enable')
  await tool.waitForTicks(2)
  const [first, second] = tool.ticks as [number, number]
  expect(Number.isInteger(first) && second === first + 1, `Sample.tick ticks are not numbered in order: ${tool.ticks}`)
  passed(`Sample.tick arrives while enabled (seq ${first}, ${second})`)

  await tool.call('Sample.disable')
  const received = tool.ticks.length
  await Bun.sleep(3_000)
  expect(tool.ticks.length === received, 'Sample.tick ticks arrived after disable')
  passed('no Sample.tick for 3 s after disable')

  // The hub hides events nobody enabled, so ask the numbering whether the module itself stopped.
  const last = tool.ticks[received - 1]!
  await tool.call('Sample.enable')
  await tool.waitForTicks(received + 1)
  const resumed = tool.ticks[received]!
  await tool.call('Sample.disable')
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

// The agent and the facade against fake native objects, as the plugin would bundle them.
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { hubURL } from './hub-url'

const created: FakeSession[] = []
const connected: string[] = []
const warnings: string[] = []
let serverURL: () => string

class FakeSession {
  static connect(url: string): void {
    connected.push(url)
  }
  calls: unknown[][] = []
  constructor() {
    created.push(this)
  }
  registerDomain(...args: unknown[]): void {
    this.calls.push(['registerDomain', ...args])
  }
  emit(...args: unknown[]): void {
    this.calls.push(['emit', ...args])
  }
  sendBlob(data: ArrayBuffer): number {
    this.calls.push(['sendBlob', data])
    return 0
  }
  setEnabledListener(...args: unknown[]): void {
    this.calls.push(['setEnabledListener', ...args])
  }
  /** Every HybridObject has it. */
  dispose(): void {
    this.calls.push(['dispose'])
  }
}

mock.module('./DebugSession.nitro', () => ({ DebugSession: FakeSession }))
mock.module('nitro-ui-dev', () => ({ DevBundles: { getServerURL: () => serverURL() } }))

// What the plugin does to the agent as it bundles it.
Bun.plugin({
  name: 'inline-agent-config',
  setup(build) {
    build.onLoad({ filter: /[/\\]src[/\\]agent\.ts$/ }, async ({ path }) => ({
      contents: (await Bun.file(path).text()).replace(`'__NITRO_UI_DEBUGGER_CONFIG__'`, `'{"port":9230}'`),
      loader: 'ts',
    }))
  },
})

const global = globalThis as { __nitroUIDebuggerSession?: unknown }
console.warn = (message: string) => void warnings.push(message)

/** Evaluates the agent again, as a second copy in the same runtime would. */
const runAgent = (): Promise<unknown> => {
  delete require.cache[require.resolve('./agent')]
  return import('./agent')
}

beforeEach(() => {
  delete global.__nitroUIDebuggerSession
  created.length = connected.length = warnings.length = 0
  serverURL = () => 'http://192.168.1.4:8081'
})

describe('agent', () => {
  test('keeps one session per runtime and connects to the hub on the dev server host', async () => {
    await runAgent()
    const session = global.__nitroUIDebuggerSession
    await runAgent()
    expect(created).toHaveLength(1)
    expect(session).toBeDefined()
    expect(global.__nitroUIDebuggerSession).toBe(session)
    // It ran twice: the native side ignores a URL it is already connected to.
    expect(connected).toEqual(['ws://192.168.1.4:9230/device', 'ws://192.168.1.4:9230/device'])
    expect(warnings).toEqual([])
  })

  test('without a dev server it still creates the session and lets the app start', async () => {
    serverURL = () => {
      throw new Error('No Debug server is selected.')
    }
    await runAgent()
    expect(created).toHaveLength(1)
    expect(connected).toEqual([])
    expect(warnings).toEqual(['[nitro-ui-debugger] could not connect to the hub: No Debug server is selected.'])
  })
})

describe('facade', () => {
  test('forwards to the one session', async () => {
    const facade = await import('./index')
    const handler = () => '{}'
    const listener = () => {}
    const data = new ArrayBuffer(2)
    facade.registerDomain('AppState', handler)
    facade.emit('AppState', 'changed', '{}')
    expect(facade.sendBlob(data)).toBe(0)
    facade.setEnabledListener('AppState', listener)
    expect(created).toHaveLength(1)
    expect(created[0]!.calls).toEqual([
      ['registerDomain', 'AppState', handler],
      ['emit', 'AppState', 'changed', '{}'],
      ['sendBlob', data],
      ['setEnabledListener', 'AppState', listener],
    ])
  })
})

describe('getDebugSession', () => {
  test('offers no way to dispose the native session, which only the end of the runtime may release', async () => {
    const { getDebugSession } = await import('./index')
    const session = getDebugSession()
    expect(session).toBe(getDebugSession())
    expect(created).toHaveLength(1)
    expect('dispose' in session).toBe(false)
    expect(Object.keys(session).sort()).toEqual(['emit', 'generation', 'registerDomain', 'sendBlob', 'setEnabledListener'])
    // @ts-expect-error: not part of the type either
    session.dispose?.()
    expect(created[0]!.calls).toEqual([])
  })
})

describe('hubURL', () => {
  test.each([
    ['http://localhost:8081', 'ws://localhost:9230/device'],
    ['http://10.0.2.2:8081/', 'ws://10.0.2.2:9230/device'],
    ['https://dev.example.test/index.bundle?platform=ios', 'ws://dev.example.test:9230/device'],
    ['http://user:secret@mac.local:8081', 'ws://mac.local:9230/device'],
    ['http://[fe80::1]:8081', 'ws://[fe80::1]:9230/device'],
  ])('%s', (server, hub) => {
    expect(hubURL(server, 9230)).toBe(hub)
  })

  test.each(['', 'localhost:8081', 'http://', 'file:///var/app.jsbundle'])('refuses %j', (server) => {
    expect(() => hubURL(server, 9230)).toThrow('not a dev server URL')
  })
})

// The TypeScript examples against a real hub. The device is a fake on `packages/link`: it runs
// `app/cart-debug.ts` through the real facade, over a stand-in for the native DebugSession that follows
// the native rules the example depends on.
import { describe, expect, it, mock } from 'bun:test'
import { join } from 'node:path'

import { createDebuggerPlugin } from '../../../packages/debugger/plugin'
import {
  cleanup,
  Client,
  connectTool as connectRawTool,
  helloMessage,
  hubFixture,
  until,
  type HubFixture,
  type Json,
} from '../../../packages/debugger/plugin/test/harness'
import { validateMessage } from '../../../packages/protocol/src/index'
import appConfig from '../app/app.json'
import { connectTool, readChannel } from '../tool/client'
import { watchDevices } from '../tool/devices'

type Handler = (method: string, params: string) => string

/** One JS runtime of the fake device. */
class Runtime {
  readonly handlers = new Map<string, Handler>()
  readonly listeners = new Map<string, (enabled: boolean) => void>()
  blobs: ArrayBuffer[] | undefined
  send: (message: Json) => void = () => {}
}
let runtime = new Runtime()

mock.module(join(import.meta.dir, '../../../packages/debugger/src/DebugSession.nitro.ts'), () => ({
  DebugSession: class {
    readonly generation = 1
    registerDomain(name: string, handler: Handler) {
      // As in the core: a name is taken for the rest of the runtime that registered it.
      if (runtime.handlers.has(name)) throw new Error(`cannot register the domain "${name}"`)
      runtime.handlers.set(name, handler)
    }
    emit(domain: string, event: string, json: string) {
      runtime.send({ method: `${domain}.${event}`, params: JSON.parse(json) })
    }
    sendBlob(data: ArrayBuffer) {
      if (runtime.blobs === undefined) throw new Error('sendBlob works only inside a handler')
      return runtime.blobs.push(data.slice(0)) - 1
    }
    setEnabledListener(domain: string, listener: (enabled: boolean) => void) {
      runtime.listeners.set(domain, listener)
    }
  },
}))

const cartPath = join(import.meta.dir, '../app/cart-debug.ts')
const samples = join(import.meta.dir, '../../../apps/example/Modules')

/** Runs the example module as the app would, again if it already ran. */
async function evaluateCart(): Promise<void> {
  delete require.cache[cartPath]
  await import(cartPath)
}

function newRuntime(): void {
  runtime = new Runtime()
  const globals = globalThis as { acmeCartHandler?: unknown; sampleJsHandler?: unknown; __nitroUIDebuggerSession?: unknown }
  delete globals.acmeCartHandler
  delete globals.sampleJsHandler
  delete globals.__nitroUIDebuggerSession
}

/** Answers requests the way the device core does, including the frame order of a blob. */
async function cartDevice(fixture: HubFixture): Promise<Client> {
  const device = await Client.connect(fixture.url('/device'))
  runtime.send = (message) => device.send(message)
  device.onMessage = ({ id, method, params }: Json) => {
    if (method === undefined || id === undefined) return
    const [domain, name] = (method as string).split('.') as [string, string]
    if (name === 'enable' || name === 'disable') {
      device.send({ id, result: {} })
      runtime.listeners.get(domain)?.(name === 'enable')
      return
    }
    const blobs: ArrayBuffer[] = []
    runtime.blobs = blobs
    let result: unknown
    try {
      result = JSON.parse(runtime.handlers.get(domain)!(method, JSON.stringify(params ?? null)))
    } catch (error) {
      const [, code = 'Internal', message = ''] = /^(?:Error: )?(\w+): (.*)$/.exec(String(error)) ?? []
      device.send({ id, error: { code, message } })
      return
    } finally {
      runtime.blobs = undefined
    }
    if (blobs.length === 0) return device.send({ id, result })
    void (async () => {
      const channels = await Promise.all(blobs.map(() => device.link.openChannel({ signal: AbortSignal.timeout(5000) })))
      device.send({ id, result, channels: channels.map((channel) => channel.id) })
      for (const [index, channel] of channels.entries()) {
        void channel.readable.cancel()
        const writer = channel.writable.getWriter()
        await writer.write(new Uint8Array(blobs[index]!))
        await writer.close()
      }
    })()
  }
  device.send(helloMessage({ domains: [] }))
  device.send({ method: 'Target.created', params: { target: 'js', generation: 1 } })
  for (const name of runtime.handlers.keys()) {
    device.send({ method: 'Device.domainAdded', params: { name, version: 1, target: 'js', generation: 1 } })
  }
  return device
}

function run(script: string, url: string) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '../tool', script), url], {
    cwd: join(import.meta.dir, '..'),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  cleanup(() => child.kill())
  return child
}

describe('the app and tool examples', () => {
  it('cart-tool.ts gets items, events and the export from cart-debug.ts', async () => {
    newRuntime()
    await evaluateCart()
    const fixture = await hubFixture()
    await cartDevice(fixture)
    const child = run('cart-tool.ts', fixture.url('/tool'))
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    console.log(stdout.trimEnd())
    expect(stderr).toBe('')
    expect(code).toBe(0)
    expect(stdout).toContain('"sku":"MUG-01","title":"Enamel mug","quantity":2')
    // One event for the enable, one for the new quantity.
    expect(stdout.match(/^changed /gm)).toHaveLength(2)
    expect(stdout).toContain('export MUG-01,3 TEE-07,1')
  }, 30_000)

  it('cart-debug.ts survives a hot update and a reload', async () => {
    newRuntime()
    await evaluateCart()
    const first = (globalThis as { acmeCartHandler?: Handler }).acmeCartHandler
    // Same runtime: no second registerDomain, and the newest code answers.
    await evaluateCart()
    expect((globalThis as { acmeCartHandler?: Handler }).acmeCartHandler).not.toBe(first)
    expect(JSON.parse(runtime.handlers.get('AcmeCart')!('AcmeCart.getItems', 'null')).items).toHaveLength(2)
    // A new runtime registers again.
    newRuntime()
    await evaluateCart()
    expect(runtime.handlers.has('AcmeCart')).toBe(true)
  })

  it('cart-debug.ts answers bad params with InvalidParams', async () => {
    newRuntime()
    await evaluateCart()
    const handler = runtime.handlers.get('AcmeCart')!
    expect(() => handler('AcmeCart.setQuantity', '{"sku":"NOPE","quantity":1}')).toThrow('InvalidParams: ')
    expect(() => handler('AcmeCart.nothing', 'null')).toThrow('MethodNotFound: ')
  })

  it('a blob channel cannot be closed once the device has stopped it', async () => {
    newRuntime()
    await evaluateCart()
    const fixture = await hubFixture()
    const device = await cartDevice(fixture)
    const tool = await connectTool(fixture.url('/tool'))
    cleanup(() => tool.close())
    await device.sync()
    const [info] = (await tool.request('Hub.listDevices')).result as { deviceKey: string }[]
    const { channels } = await tool.request('AcmeCart.export', undefined, info!.deviceKey)
    expect(new TextDecoder().decode(await readChannel(channels[0]!))).toBe('MUG-01,2\nTEE-07,1')
    const writer = channels[0]!.writable.getWriter()
    // The device's STOP reaches the tool: the writable errors, and closing it rejects.
    await expect(writer.closed).rejects.toMatchObject({ reason: 'stopped' })
    writer.releaseLock()
    await expect(channels[0]!.writable.close()).rejects.toThrow()
  })

  it('devices.ts keeps a domain that a new runtime took over before the old one ended', async () => {
    const fixture = await hubFixture()
    const tool = await connectTool(fixture.url('/tool'))
    cleanup(() => tool.close())
    const devices = await watchDevices(tool)
    const device = await Client.connect(fixture.url('/device'))
    device.send(helloMessage({ domains: [{ name: 'AcmeStorage', version: 1 }] }))
    const js = (name: string, generation: number) => ({ name, version: 1, target: 'js', generation })
    const target = (method: string, generation: number) => ({ method, params: { target: 'js', generation } })
    device.send(target('Target.created', 1))
    device.send({ method: 'Device.domainAdded', params: js('AcmeCart', 1) })
    // A device may send the new runtime's messages before the old one's `Target.destroyed`.
    device.send({ method: 'Device.domainRemoved', params: { name: 'AcmeCart' } })
    device.send(target('Target.created', 2))
    device.send({ method: 'Device.domainAdded', params: js('AcmeCart', 2) })
    device.send(target('Target.destroyed', 1))
    await device.sync()
    await tool.request('Hub.time')
    expect([...[...devices.values()][0]!.domains].sort()).toEqual(['AcmeCart', 'AcmeStorage'])
    await device.link.close()
    await until(() => devices.size === 0, 'deviceRemoved')
  })

  it('list-devices.ts prints each device and its domains', async () => {
    const fixture = await hubFixture()
    const device = await Client.connect(fixture.url('/device'))
    device.send(helloMessage({ simulatorUdid: 'FAKE-UDID', domains: [{ name: 'AcmeStorage', version: 1 }] }))
    await device.sync()
    const child = run('list-devices.ts', fixture.url('/tool'))
    const stdout = await new Response(child.stdout).text()
    expect(await child.exited).toBe(0)
    expect(stdout).toContain('Test Phone (ios, FAKE-UDID)  com.example.app\n  AcmeStorage\n')
  }, 30_000)

  it('catalog-tool.ts answers a request from a device', async () => {
    const fixture = await hubFixture()
    const child = run('catalog-tool.ts', fixture.url('/tool'))
    const reader = child.stdout.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('serving AcmeCatalog')
    const device = await Client.connect(fixture.url('/device'))
    device.send(helloMessage())
    const reply = await device.call('AcmeCatalog.lookup', { sku: 'MUG-01' })
    expect(reply.result).toEqual({ sku: 'MUG-01', price: 1200 })
  }, 30_000)
})

describe('the JS-only sample library', () => {
  it('passes tools/check.ts', async () => {
    newRuntime()
    await import(join(samples, 'SampleJs/src/debug.ts'))
    const fixture = await hubFixture()
    await cartDevice(fixture)
    const check = join(samples, 'ThirdPartySample/tools/check.ts')
    const child = Bun.spawn([process.execPath, check, '--domain', 'SampleJs', '--url', fixture.url('/tool')], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    cleanup(() => child.kill())
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    console.log(stdout.trimEnd())
    expect(stderr).toBe('')
    expect(code).toBe(0)
  }, 30_000)
})

describe('the other examples', () => {
  it('app.json holds options the plugin accepts', async () => {
    const [specifier, options] = appConfig.bundler.plugins[0] as [string, unknown]
    expect(specifier).toBe('nitro-ui-debugger/plugin')
    expect(() => createDebuggerPlugin(options)).not.toThrow()
  })

  it('every message in messages.jsonl is a valid envelope', async () => {
    const lines = (await Bun.file(join(import.meta.dir, '../messages.jsonl')).text()).trim().split('\n')
    for (const line of lines) expect(validateMessage(JSON.parse(line))).toMatchObject({ ok: true })
  })

  it('a hub refuses a device request for a domain no tool serves', async () => {
    const fixture = await hubFixture()
    await connectRawTool(fixture)
    const device = await Client.connect(fixture.url('/device'))
    device.send(helloMessage())
    expect((await device.call('AcmeCatalog.lookup')).error.code).toBe('TargetUnavailable')
  })
})

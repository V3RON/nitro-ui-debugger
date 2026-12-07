// Tool protocol: ids, timeouts, disconnects, announcements, enables and device requests (§5.3, §7.5).
import { describe, expect, it } from 'bun:test'

import { Client, connectDevice, connectTool, FakeClock, helloMessage, hubFixture, listDevices } from './harness'

const replyTo = (device: Client, method: string) => device.next((m) => m.method === method, method)

describe('requests to a device', () => {
  it('two tools sending the same id each get their own response', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const [one, two] = [await connectTool(hub), await connectTool(hub)]

    one.send({ id: 41, method: 'Vendor.echo', params: { from: 'one' }, device: device.key, target: 'js' })
    two.send({ id: 41, method: 'Vendor.echo', params: { from: 'two' }, device: device.key })
    const first = await replyTo(device, 'Vendor.echo')
    const second = await replyTo(device, 'Vendor.echo')
    expect(first.id).not.toBe(second.id)
    // `device` and `target` are between tools and the hub only.
    expect(Object.keys(first).sort()).toEqual(['id', 'method', 'params'])

    // Replies in the other order.
    device.send({ id: second.id, result: { echo: second.params.from } })
    device.send({ id: first.id, result: { echo: first.params.from } })
    expect(await one.response(41)).toEqual({ id: 41, result: { echo: 'one' }, device: device.key })
    expect(await two.response(41)).toEqual({ id: 41, result: { echo: 'two' }, device: device.key })
  })

  it('answers InvalidParams without a device and TargetUnavailable for an unknown one', async () => {
    const hub = await hubFixture()
    const tool = await connectTool(hub)
    expect((await tool.call('Vendor.echo')).error.code).toBe('InvalidParams')
    expect((await tool.call('Vendor.echo', {}, { device: 'nope' })).error.code).toBe('TargetUnavailable')
    expect((await tool.call('Vendor.enable', {}, { device: 'nope' })).error.code).toBe('TargetUnavailable')
    expect((await tool.call('Hub.nope')).error.code).toBe('MethodNotFound')
  })

  it("passes the device's errors through and refuses an invalid envelope with its id", async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)

    const id = tool.request('Nope.missing', undefined, { device: device.key })
    const request = await replyTo(device, 'Nope.missing')
    device.send({ id: request.id, error: { code: 'TargetUnavailable', message: 'no such domain' } })
    expect((await tool.response(id)).error).toEqual({ code: 'TargetUnavailable', message: 'no such domain' })

    tool.send({ id: 50, method: 'lowercase', device: device.key })
    expect((await tool.response(50)).error.code).toBe('InvalidParams')
    tool.send({ id: 51, method: 'Vendor.big', params: 'x'.repeat(1024 * 1024), device: device.key })
    expect((await tool.response(51)).error.code).toBe('InvalidParams')

    // An invalid reply fails the request it answers.
    const pending = tool.request('Vendor.echo', undefined, { device: device.key })
    const forwarded = await replyTo(device, 'Vendor.echo')
    device.send({ id: forwarded.id, result: 1, error: { code: 'Internal', message: 'both' } })
    expect((await tool.response(pending)).error.code).toBe('Internal')
    expect(device.received('Vendor.big')).toEqual([])
  })
})

describe('domain announcements', () => {
  it('are reflected in listDevices, forwarded to tools, and set the timeout', async () => {
    const clock = new FakeClock()
    const hub = await hubFixture({ clock })
    const device = await connectDevice(hub, { domains: [{ name: 'Screenshot', version: 1 }] })
    const tool = await connectTool(hub)

    device.send({ method: 'Target.created', params: { target: 'js', generation: 1 } })
    device.send({ method: 'Device.domainAdded', params: { name: 'Native', version: 2 } })
    device.send({ method: 'Device.domainAdded', params: { name: 'Script', version: 1, target: 'js', generation: 1 } })
    device.send({ method: 'Device.domainAdded', params: { name: 'Moving', version: 1, target: 'js', generation: 1 } })
    device.send({ method: 'Device.domainRemoved', params: { name: 'Screenshot' } })
    await device.sync()
    await tool.sync()
    expect(tool.received('Device.domainAdded').map((m) => [m.params.name, m.device])).toEqual(
      ['Native', 'Script', 'Moving'].map((name) => [name, device.key]),
    )
    expect(tool.received('Device.domainRemoved')).toHaveLength(1)
    expect(tool.received('Target.created')).toEqual([
      { method: 'Target.created', params: { target: 'js', generation: 1 }, device: device.key },
    ])
    expect(await listDevices(tool)).toEqual([
      {
        deviceKey: device.key,
        name: 'Test Phone',
        platform: 'ios',
        appId: 'com.example.app',
        connected: true,
        model: 'iPhone',
        osVersion: '27.0',
        domains: [
          { name: 'Native', version: 2 },
          { name: 'Script', version: 1 },
          { name: 'Moving', version: 1 },
        ],
        targets: [
          {
            target: 'js',
            generation: 1,
            domains: [
              { name: 'Script', version: 1 },
              { name: 'Moving', version: 1 },
            ],
          },
        ],
      },
    ])

    // A newer runtime takes over one name; the old runtime ends without removing the other.
    device.send({ method: 'Target.created', params: { target: 'js', generation: 2 } })
    device.send({ method: 'Device.domainAdded', params: { name: 'Moving', version: 3, target: 'js', generation: 2 } })
    device.send({ method: 'Target.destroyed', params: { target: 'js', generation: 1 } })
    await device.sync()
    await tool.sync()
    const [listed] = await listDevices(tool)
    expect(listed!.domains).toEqual([
      { name: 'Native', version: 2 },
      { name: 'Moving', version: 3 },
    ])
    expect(listed!.targets).toEqual([{ target: 'js', generation: 2, domains: [{ name: 'Moving', version: 3 }] }])
    expect(tool.received('Target.destroyed')).toHaveLength(1)
  })

  // D-10: a dying runtime's removals go out at once, and a newer runtime can register before it is destroyed.
  it('keeps a newer runtime\'s domain that arrives before the older runtime is destroyed', async () => {
    const clock = new FakeClock()
    const hub = await hubFixture({ clock })
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    const js = (method: string, generation: number, extra = {}) =>
      device.send({ method, params: { target: 'js', generation, ...extra } })

    js('Target.created', 1)
    js('Device.domainAdded', 1, { name: 'Script', version: 1 })
    js('Device.domainAdded', 1, { name: 'Gone', version: 1 })
    device.send({ method: 'Device.domainRemoved', params: { name: 'Script' } })
    device.send({ method: 'Device.domainRemoved', params: { name: 'Gone' } })
    js('Target.created', 2)
    js('Device.domainAdded', 2, { name: 'Script', version: 2 })
    js('Target.destroyed', 1)
    await device.sync()
    await tool.sync()

    const [listed] = await listDevices(tool)
    expect(listed!.domains).toEqual([{ name: 'Script', version: 2 }])
    expect(listed!.targets).toEqual([{ target: 'js', generation: 2, domains: [{ name: 'Script', version: 2 }] }])
    // Still a JS domain.
    const id = tool.request('Script.run', undefined, { device: device.key })
    await replyTo(device, 'Script.run')
    clock.advance(5_000)
    expect((await tool.response(id)).error.code).toBe('Timeout')
  })

  it('a JS domain times out after 5 s, a native one after 10 s, and late replies are dropped', async () => {
    const clock = new FakeClock()
    const hub = await hubFixture({ clock })
    const device = await connectDevice(hub, { domains: [{ name: 'Native', version: 1 }] })
    const tool = await connectTool(hub)
    device.send({ method: 'Device.domainAdded', params: { name: 'Script', version: 1, target: 'js', generation: 1 } })
    await device.sync()

    const script = tool.request('Script.run', undefined, { device: device.key })
    const native = tool.request('Native.run', undefined, { device: device.key })
    const forwarded = await replyTo(device, 'Script.run')
    await replyTo(device, 'Native.run')

    clock.advance(4_999)
    await tool.sync()
    expect(tool.all.filter((m) => m.error !== undefined)).toEqual([])
    clock.advance(1)
    expect((await tool.response(script)).error.code).toBe('Timeout')

    clock.advance(4_999)
    await tool.sync()
    expect(tool.all.filter((m) => m.id === native)).toEqual([])
    clock.advance(1)
    expect((await tool.response(native)).error.code).toBe('Timeout')

    device.send({ id: forwarded.id, result: { late: true } })
    await device.sync()
    await tool.sync()
    expect(tool.all.filter((m) => m.id === script)).toHaveLength(1)
  })
})

describe('device labels', () => {
  it('reach tools in deviceAdded and listDevices, without the ones hello left out', async () => {
    const hub = await hubFixture()
    const tool = await connectTool(hub)
    await connectDevice(hub, { stableId: 'sim', model: 'iPhone18,1', osVersion: '27.1', simulatorUdid: 'SIM-UDID' })
    await connectDevice(hub, { stableId: 'emu', platform: 'android', model: 'sdk_gphone', avdName: 'Pixel_10' })
    await connectDevice(hub, { stableId: 'phone' })

    const labels = ({ model, osVersion, simulatorUdid, avdName }: Record<string, any>) => ({
      model,
      osVersion,
      ...(simulatorUdid === undefined ? {} : { simulatorUdid }),
      ...(avdName === undefined ? {} : { avdName }),
    })
    const expected = [
      { model: 'iPhone18,1', osVersion: '27.1', simulatorUdid: 'SIM-UDID' },
      { model: 'sdk_gphone', osVersion: '27.0', avdName: 'Pixel_10' },
      { model: 'iPhone', osVersion: '27.0' },
    ]
    await tool.sync()
    const added = tool.received('Hub.deviceAdded').map((m) => m.params)
    const listed = await listDevices(tool)
    for (const devices of [added, listed]) {
      expect(devices.map(labels)).toStrictEqual(expected)
      expect(devices.map((d) => ['simulatorUdid' in d, 'avdName' in d])).toEqual([
        [true, false],
        [false, true],
        [false, false],
      ])
    }
  })
})

describe('disconnects', () => {
  it('a device that leaves fails its pending requests with TargetUnavailable', async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    const id = tool.request('Vendor.slow', undefined, { device: device.key })
    await replyTo(device, 'Vendor.slow')

    await device.link.close()
    expect((await tool.response(id)).error.code).toBe('TargetUnavailable')
    const removed = await tool.next((m) => m.method === 'Hub.deviceRemoved')
    expect(removed).toEqual({ method: 'Hub.deviceRemoved', params: { deviceKey: device.key }, device: device.key })
    expect(await listDevices(tool)).toEqual([])
  })

  it("a tool that leaves does not get its replies delivered to anyone else", async () => {
    const hub = await hubFixture()
    const device = await connectDevice(hub)
    const [gone, staying] = [await connectTool(hub), await connectTool(hub)]
    gone.request('Vendor.slow', undefined, { device: device.key })
    const forwarded = await replyTo(device, 'Vendor.slow')
    await gone.link.close()
    await staying.sync()
    device.send({ id: forwarded.id, result: {} })
    await device.sync()
    await staying.sync()
    expect(staying.all.filter((m) => m.result !== undefined && m.result.now === undefined)).toEqual([])
  })
})

describe('enable aggregation', () => {
  async function setup() {
    const hub = await hubFixture()
    const device = await connectDevice(hub, { processId: 'app-1' })
    // The fake device answers enables, as the native core does.
    const answer = (client: Client) => (client.onMessage = (m) => {
      if (m.id !== undefined && /\.(enable|disable)$/.test(m.method ?? '')) client.send({ id: m.id, result: {} })
    })
    answer(device)
    return { hub, device, answer, one: await connectTool(hub), two: await connectTool(hub) }
  }
  const enables = (device: Client) => device.all.filter((m) => /\.(enable|disable)$/.test(m.method ?? '')).map((m) => m.method)

  it('forwards the first enable and the last disable', async () => {
    const { device, one, two } = await setup()
    expect((await one.call('Log.enable', undefined, { device: device.key })).result).toEqual({})
    expect((await two.call('Log.enable', undefined, { device: device.key })).result).toEqual({})
    await device.sync()
    expect(enables(device)).toEqual(['Log.enable'])

    device.send({ method: 'Log.entry', params: { level: 'log', message: 'both', timestamp: 1 } })
    await device.sync()
    await one.sync()
    await two.sync()
    expect([one, two].map((tool) => tool.received('Log.entry').length)).toEqual([1, 1])

    expect((await one.call('Log.disable', undefined, { device: device.key })).result).toEqual({})
    await device.sync()
    expect(enables(device)).toEqual(['Log.enable'])
    device.send({ method: 'Log.entry', params: { level: 'log', message: 'two only', timestamp: 2 } })
    await device.sync()
    await one.sync()
    await two.sync()
    expect([one, two].map((tool) => tool.received('Log.entry').length)).toEqual([1, 2])

    expect((await two.call('Log.disable', undefined, { device: device.key })).result).toEqual({})
    expect(enables(device)).toEqual(['Log.enable', 'Log.disable'])
    // Nobody subscribed: dropped. State events are not.
    device.send({ method: 'Log.entry', params: { level: 'log', message: 'nobody', timestamp: 3 } })
    device.send({ method: 'Target.created', params: { target: 'js', generation: 1 } })
    await device.sync()
    await two.sync()
    expect(two.received('Log.entry')).toHaveLength(2)
    expect(two.received('Target.created')).toHaveLength(1)
  })

  it('counts a disconnecting tool as disabling everything it enabled', async () => {
    const { device, one, two } = await setup()
    await one.call('Log.enable', undefined, { device: device.key })
    await one.call('Vendor.enable', undefined, { device: device.key })
    await two.call('Log.enable', undefined, { device: device.key })
    await one.link.close()
    await device.next((m) => m.method === 'Vendor.disable')
    await device.sync()
    expect(enables(device)).toEqual(['Log.enable', 'Vendor.enable', 'Vendor.disable'])
    await two.link.close()
    await device.next((m) => m.method === 'Log.disable')
  })

  it('re-sends enables right after hello, including for a domain not registered yet', async () => {
    const { hub, device, answer, one, two } = await setup()
    await one.call('Log.enable', undefined, { device: device.key })
    // A JS domain that no runtime has registered yet.
    await two.call('Script.enable', undefined, { device: device.key })
    await device.link.close()
    await one.next((m) => m.method === 'Hub.deviceRemoved')

    const again = await Client.connect(hub.url('/device'))
    answer(again)
    again.send(helloMessage({ processId: 'app-1' }))
    await again.next((m) => m.method === 'Script.enable')
    await again.sync()
    expect(again.all.slice(0, 2).map((m) => m.method)).toEqual(['Log.enable', 'Script.enable'])

    again.send({ method: 'Script.ready', params: {} })
    await again.sync()
    expect(await two.next((m) => m.method === 'Script.ready')).toMatchObject({ device: device.key })
  })

  it('lets a tool disable while the device is away', async () => {
    const { hub, device, one } = await setup()
    await one.call('Log.enable', undefined, { device: device.key })
    await device.link.close()
    await one.next((m) => m.method === 'Hub.deviceRemoved')
    expect((await one.call('Log.disable', undefined, { device: device.key })).result).toEqual({})
    const again = await connectDevice(hub, { processId: 'app-1' })
    await again.sync()
    expect(enables(again)).toEqual([])
  })

  it('shares the outcome of an unanswered enable, and forgets one that failed', async () => {
    const { device, one, two } = await setup()
    device.onMessage = undefined
    const first = one.request('Log.enable', undefined, { device: device.key })
    const request = await device.next((m) => m.method === 'Log.enable')
    const second = two.request('Log.enable', undefined, { device: device.key })
    await two.sync()
    expect(two.all.filter((m) => m.id === second)).toEqual([])
    device.send({ id: request.id, error: { code: 'Internal', message: 'no' } })
    expect((await one.response(first)).error.code).toBe('Internal')
    expect((await two.response(second)).error.code).toBe('Internal')

    one.request('Log.enable', undefined, { device: device.key })
    await device.next((m) => m.method === 'Log.enable')
  })
})

describe('requests from a device', () => {
  it('are answered by the hub or the tool that registered the domain', async () => {
    const hub = await hubFixture()
    const [one, two] = [await connectDevice(hub), await connectDevice(hub, { stableId: 'stable-2' })]
    const tool = await connectTool(hub, 'inspector')

    expect((await one.call('Hub.time')).result.now).toBeGreaterThan(0)
    expect((await one.call('Hub.listDevices')).error.code).toBe('MethodNotFound')
    expect((await one.call('Vendor.ask')).error.code).toBe('TargetUnavailable')

    expect((await tool.call('Hub.registerDomain', { name: 'Vendor' })).result).toEqual({})
    expect((await tool.call('Hub.registerDomain', { name: 'Log' })).error.code).toBe('InvalidParams')
    const other = await connectTool(hub)
    expect((await other.call('Hub.registerDomain', { name: 'Vendor' })).error.code).toBe('InvalidParams')

    // Both devices send id 77.
    one.send({ id: 77, method: 'Vendor.ask', params: { n: 1 } })
    two.send({ id: 77, method: 'Vendor.ask', params: { n: 2 } })
    const asked = [await replyTo(tool, 'Vendor.ask'), await replyTo(tool, 'Vendor.ask')]
    expect(asked[0]!.id).not.toBe(asked[1]!.id)
    for (const request of asked) {
      expect(request.device).toBe(request.params.n === 1 ? one.key : two.key)
      tool.send({ id: request.id, result: { n: request.params.n }, device: request.device })
    }
    expect(await one.response(77)).toEqual({ id: 77, result: { n: 1 } })
    expect(await two.response(77)).toEqual({ id: 77, result: { n: 2 } })

    // The tool leaves with a request open.
    one.send({ id: 78, method: 'Vendor.ask' })
    await replyTo(tool, 'Vendor.ask')
    await tool.link.close()
    expect((await one.response(78)).error.code).toBe('TargetUnavailable')
    expect((await one.call('Vendor.ask')).error.code).toBe('TargetUnavailable')
    expect(hub.logger.matching(/tool inspector connected/)).toHaveLength(1)
  })

  it('time out after 10 s', async () => {
    const clock = new FakeClock()
    const hub = await hubFixture({ clock })
    const device = await connectDevice(hub)
    const tool = await connectTool(hub)
    await tool.call('Hub.registerDomain', { name: 'Vendor' })
    const id = device.request('Vendor.ask')
    await replyTo(tool, 'Vendor.ask')
    clock.advance(10_000)
    expect((await device.response(id)).error.code).toBe('Timeout')
  })

  it('accepts Hub.hello as an event too', async () => {
    const hub = await hubFixture()
    const tool = await connectTool(hub)
    tool.send({ method: 'Hub.hello', params: { name: 'cli' } })
    await tool.sync()
    expect(hub.logger.matching(/tool cli connected/)).toHaveLength(1)
  })
})

// tools/check.ts against a real hub: with a fake device on packages/link, which can also misbehave,
// and with the module's real native binding (when test/run.sh has built it).
import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'

import {
  cleanup,
  Client,
  helloMessage,
  hubFixture,
  type HubFixture,
  type Json,
} from '../../../../../packages/debugger/plugin/test/harness'

const check = join(import.meta.dir, '../tools/check.ts')
const UDID = 'FAKE-UDID'

type Fault = 'no-domain' | 'wrong-echo' | 'later-is-synchronous' | 'keeps-ticking' | 'never-ticks' | 'no-error'

async function fakeDevice(fixture: HubFixture, fault?: Fault, udid = UDID): Promise<void> {
  const device = await Client.connect(fixture.url('/device'))
  let seq = 0
  let timer: ReturnType<typeof setInterval> | undefined
  cleanup(() => clearInterval(timer))
  const reply = (id: number, result: unknown) => device.send({ id, result })

  device.onMessage = ({ id, method, params }: Json) => {
    // Replies to this device's own calls have no method.
    if (method === undefined || id === undefined) return
    const echo = fault === 'wrong-echo' ? null : (params ?? null)
    if (method === 'Sample.ping') reply(id, { pong: true, echo })
    else if (method === 'Sample.later') {
      const answer = () => reply(id, { later: true, echo })
      if (fault === 'later-is-synchronous') answer()
      else setTimeout(answer, 200)
    } else if (method === 'Sample.hubTime') {
      void device.call('Hub.time').then((message) => reply(id, message.result))
    } else if (method === 'Sample.enable') {
      reply(id, {})
      clearInterval(timer)
      if (fault !== 'never-ticks') {
        timer = setInterval(() => device.send({ method: 'Sample.tick', params: { seq: ++seq } }), 300)
      }
    } else if (method === 'Sample.disable') {
      reply(id, {})
      if (fault !== 'keeps-ticking') clearInterval(timer)
    } else if (fault !== 'no-error') {
      device.send({ id, error: { code: 'MethodNotFound', message: `no method ${method}` } })
    } else reply(id, {})
  }
  const domains = fault === 'no-domain' ? [] : [{ name: 'Sample', version: 1 }]
  device.send(helloMessage({ domains, simulatorUdid: udid, stableId: udid }))
}

async function runCheck(fixture: HubFixture, ...args: string[]) {
  const child = Bun.spawn([process.execPath, check, '--url', fixture.url('/tool'), ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code, stdout, stderr }
}

describe('tools/check.ts', () => {
  it('passes against a well-behaved device, picked by its simulator UDID', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, 'wrong-echo', 'ANOTHER')
    await fakeDevice(fixture)
    const { code, stdout, stderr } = await runCheck(fixture, '--udid', UDID)
    console.log(stdout.trimEnd())
    expect(stderr).toBe('')
    expect(code).toBe(0)
  }, 30_000)

  it('refuses to guess between two devices', async () => {
    const fixture = await hubFixture()
    await fakeDevice(fixture, undefined, 'ONE')
    await fakeDevice(fixture, undefined, 'TWO')
    const { code, stderr } = await runCheck(fixture, '--wait', '1')
    expect(code).toBe(1)
    expect(stderr).toContain('--udid')
  }, 30_000)

  const faults: [Fault, string][] = [
    ['no-domain', 'Sample is not announced'],
    ['wrong-echo', 'Sample.ping'],
    ['later-is-synchronous', 'Sample.later'],
    ['never-ticks', 'ticks'],
    ['keeps-ticking', 'kept ticking'],
    ['no-error', 'Sample.nope'],
  ]
  for (const [fault, message] of faults) {
    it(`fails on ${fault}`, async () => {
      const fixture = await hubFixture()
      await fakeDevice(fixture, fault)
      const { code, stderr } = await runCheck(fixture, '--udid', UDID, '--wait', '2')
      expect(stderr).toContain(message)
      expect(code).toBe(1)
    }, 30_000)
  }

  const hostDevice = process.env.TPS_HOST_DEVICE
  it.skipIf(!hostDevice)('passes against the real binding in a host process', async () => {
    const fixture = await hubFixture()
    const child = Bun.spawn([hostDevice!], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
    const socket = new WebSocket(fixture.url('/device'))
    cleanup(() => {
      socket.close()
      child.kill()
    })
    const open = new Promise((resolve, reject) => {
      socket.onopen = resolve
      socket.onerror = reject
    })
    socket.onmessage = (event) => {
      child.stdin.write(`${event.data}\n`)
      void child.stdin.flush()
    }
    await open
    void (async () => {
      let buffered = ''
      const decoder = new TextDecoder()
      for await (const chunk of child.stdout) {
        const lines = (buffered + decoder.decode(chunk, { stream: true })).split('\n')
        buffered = lines.pop()!
        for (const line of lines) socket.send(line)
      }
    })()
    const { code, stdout, stderr } = await runCheck(fixture, '--udid', 'HOST-DEVICE')
    console.log(stdout.trimEnd())
    expect(stderr).toBe('')
    expect(code).toBe(0)
  }, 30_000)
})

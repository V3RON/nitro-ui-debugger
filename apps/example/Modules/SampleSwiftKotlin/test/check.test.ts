// The sample's Swift and Kotlin domains on this Mac, checked by tools/check.ts through a real hub.
// test/run.sh builds the two "devices" and names their commands in the environment.
import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'

import { cleanup, connectTool, hubFixture, type HubFixture } from '../../../../../packages/debugger/plugin/test/harness'

const check = join(import.meta.dir, '../../ThirdPartySample/tools/check.ts')

/** Runs a host device and relays its lines to the hub's `/device`, and the hub's frames back. */
async function startDevice(fixture: HubFixture, command: string[]): Promise<void> {
  const child = Bun.spawn(command, { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const socket = new WebSocket(fixture.url('/device'))
  socket.binaryType = 'arraybuffer'
  cleanup(() => {
    socket.close()
    child.kill()
  })
  socket.onmessage = ({ data }) => {
    const line = typeof data === 'string' ? `T ${data}` : `B ${Buffer.from(data as ArrayBuffer).toString('base64')}`
    child.stdin.write(`${line}\n`)
    void child.stdin.flush()
  }
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  void (async () => {
    let buffered = ''
    const decoder = new TextDecoder()
    for await (const chunk of child.stdout) {
      const lines = (buffered + decoder.decode(chunk, { stream: true })).split('\n')
      buffered = lines.pop()!
      for (const line of lines) {
        socket.send(line.startsWith('B ') ? Buffer.from(line.slice(2), 'base64') : line.slice(2))
      }
    }
  })()
}

describe('SampleSwiftKotlin on the host', () => {
  for (const language of ['Swift', 'Kotlin']) {
    const command = process.env[`SSK_${language.toUpperCase()}_DEVICE`]
    it.skipIf(!command)(`passes tools/check.ts from ${language}`, async () => {
      const fixture = await hubFixture()
      await startDevice(fixture, JSON.parse(command!) as string[])
      const child = Bun.spawn(
        [process.execPath, check, '--domain', 'SampleSwiftKotlin', '--url', fixture.url('/tool'), '--udid', 'HOST-DEVICE'],
        { stdout: 'pipe', stderr: 'pipe' },
      )
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      console.log(stdout.trimEnd())
      expect(stderr).toBe('')
      expect(code).toBe(0)
      // The host's `Probe` handler throws, which has to reach the tool as the reply.
      const tool = await connectTool(fixture)
      const [info] = (await tool.call('Hub.listDevices')).result as { deviceKey: string }[]
      const reply = await tool.call('Probe.run', undefined, { device: info!.deviceKey })
      expect(reply.error).toEqual({ code: 'Internal', message: 'the probe threw' })
    }, 30_000)
  }
})

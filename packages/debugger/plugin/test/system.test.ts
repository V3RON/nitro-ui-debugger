// adb and Bonjour, against fake runners and fake executables. No devices.
import { describe, expect, it } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseDevices, systemAdb, type AdbRunner } from '../adb'
import { dnsSdAdvertiser } from '../bonjour'
import { cleanup, FakeClock, hubFixture, RecordingLogger, until } from './harness'

type FakeAdb = {
  serials: string[]
  calls: string[]
  tracks: number
  stopped: number
  update(): void
  exit(): void
  runner: AdbRunner
  reverses(): string[]
}

function fakeAdb(): FakeAdb {
  const adb: FakeAdb = {
    serials: [],
    calls: [],
    tracks: 0,
    stopped: 0,
    update: () => {},
    exit: () => {},
    runner: {
      async run(args: string[]) {
        adb.calls.push(args.join(' '))
        const list = ['List of devices attached', ...adb.serials.map((s) => `${s}\tdevice`), 'ffff\tunauthorized', '']
        return { exitCode: 0, stdout: args[0] === 'devices' ? list.join('\n') : '', stderr: '' }
      },
      track(onUpdate: () => void, onExit: () => void) {
        adb.tracks += 1
        adb.update = onUpdate
        adb.exit = onExit
        return { stop: () => void (adb.stopped += 1) }
      },
    },
    reverses: () => adb.calls.filter((call) => call.includes('reverse')),
  }
  return adb
}

/** An executable shell script that stands in for a command. */
function script(body: string): { path: string; directory: string } {
  const directory = mkdtempSync(join(tmpdir(), 'ndbg-'))
  cleanup(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'fake')
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
  return { path, directory }
}

describe('adb reverse', () => {
  it('reverses the hub port for each device that appears', async () => {
    const adb = fakeAdb()
    const clock = new FakeClock()
    const hub = await hubFixture({ adb: adb.runner, clock })
    const reverse = (serial: string) => `-s ${serial} reverse tcp:${hub.port} tcp:${hub.port}`

    adb.serials = ['emulator-5554']
    adb.update()
    await until(() => adb.reverses().length === 1, 'the first reverse')
    expect(adb.reverses()).toEqual([reverse('emulator-5554')])

    adb.serials = ['emulator-5554', 'R58M']
    adb.update()
    await until(() => adb.reverses().includes(reverse('R58M')), 'the second device')
    expect(adb.reverses()).not.toContain(reverse('ffff'))
    expect(hub.logger.matching(/adb reverse tcp:\d+ for emulator-5554/)).toHaveLength(1)

    // The tracker dies (an adb server restart): it is followed again.
    adb.exit()
    clock.advance(5_000)
    expect(adb.tracks).toBe(2)

    await hub.hub.stop()
    expect(adb.stopped).toBe(1)
  })

  it('runs the adb it is given', async () => {
    const fake = script('echo "$@" >> "$(dirname "$0")/calls"; echo out; if [ "$1" = track-devices ]; then exec sleep 30; fi')
    const adb = systemAdb(fake.path)!
    expect(await adb.run(['devices'])).toEqual({ exitCode: 0, stdout: 'out\n', stderr: '' })
    let updates = 0
    let exited = false
    const tracking = adb.track(
      () => updates++,
      () => (exited = true),
    )
    await until(() => updates > 0, 'an update')
    tracking.stop()
    await Bun.sleep(50)
    expect(exited).toBe(false)
    expect(readFileSync(join(fake.directory, 'calls'), 'utf8')).toBe('devices\ntrack-devices\n')
  })

  it('is absent without an adb', () => {
    expect(systemAdb(null)).toBeUndefined()
  })

  it('reads only ready devices', () => {
    expect(parseDevices('List of devices attached\nemulator-5554\tdevice\nabc\toffline\n\n')).toEqual(['emulator-5554'])
  })
})

describe('Bonjour', () => {
  it('registers the hub with dns-sd on macOS and stops with it', async () => {
    const fake = script('echo "$@" > "$(dirname "$0")/args"; exec sleep 30')
    const advertisement = dnsSdAdvertiser(new RecordingLogger(), fake.path, 'darwin')('example', 9230)
    const args = join(fake.directory, 'args')
    await until(() => existsSync(args) && readFileSync(args, 'utf8').endsWith('\n'), 'dns-sd to run')
    expect(readFileSync(args, 'utf8')).toBe('-R example _nitroui-debug._tcp local. 9230\n')
    advertisement.stop()
  })

  it('does nothing elsewhere, and only warns when the command is missing', () => {
    const logger = new RecordingLogger()
    dnsSdAdvertiser(logger, '/nonexistent/dns-sd', 'linux')('example', 1).stop()
    expect(logger.lines).toEqual([])
    dnsSdAdvertiser(logger, '/nonexistent/dns-sd', 'darwin')('example', 1).stop()
    expect(logger.matching(/cannot advertise/)).toHaveLength(1)
  })
})

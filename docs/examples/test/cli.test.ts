// What docs/CLI.md shows: every command runs, the output shown is what the CLI prints (the files in
// `../cli`), and the exit codes are the CLI's. The devices are fakes on a real hub.
import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { EXIT } from '../../../packages/debugger/cli/errors'
import { run } from '../../../packages/debugger/cli/run'
import { fakeDevice, type Answers, type FakeDevice } from '../../../packages/debugger/cli/test/fake-device'
import { cleanup, hubFixture, until, type HubFixture } from '../../../packages/debugger/plugin/test/harness'
import { codeBlocks, readRepositoryFile } from '../check-docs'

const doc = readRepositoryFile('docs/CLI.md')!
const shown = (file: string) => readRepositoryFile(`docs/examples/cli/${file}`)!.trimEnd()

const answers: Answers = {
  'Device.state': () => ({ result: { connected: true, generation: 1 } }),
  'SampleSwiftKotlin.ping': (params) => ({ result: { pong: true, echo: params ?? null } }),
  'SampleSwiftKotlin.blob': () => {
    const bytes = Uint8Array.from({ length: 256 * 1024 }, (_, i) => i % 251)
    return { result: { data: { channel: 0 }, byteLength: bytes.length }, blobs: [bytes] }
  },
}

const domains = [
  { name: 'Sample', version: 1 },
  { name: 'SampleSwiftKotlin', version: 1 },
]
const app = { appId: 'com.example.example', domains }

const iPhone = (fixture: HubFixture) =>
  fakeDevice(
    fixture,
    {
      ...app,
      name: 'iPhone 17 Pro',
      model: 'iPhone',
      osVersion: '27.0',
      stableId: 'docs-iphone',
      simulatorUdid: '3E1B6C2A-9D44-4F0B-8A57-2C6E91D0B7F3',
    },
    answers,
  )

const emulator = (fixture: HubFixture) =>
  fakeDevice(
    fixture,
    {
      ...app,
      platform: 'android',
      name: 'sdk_gphone64_arm64',
      model: 'sdk_gphone64_arm64',
      osVersion: '16',
      stableId: 'docs-emulator',
      avdName: 'Pixel_8',
    },
    answers,
  )

function cli(fixture: HubFixture, argv: string[], tty = false) {
  const out: string[] = []
  const err: string[] = []
  let interrupt = () => {}
  const done = run([...argv, '--url', fixture.url('/tool')], {
    out: async (line) => void out.push(line),
    err: (line) => void err.push(line),
    isTTY: tty,
    interrupted: () => new Promise((resolve) => (interrupt = resolve)),
  })
  return { out, err, done, interrupt: () => interrupt() }
}

async function output(fixture: HubFixture, argv: string[], tty = false): Promise<string> {
  const command = cli(fixture, argv, tty)
  expect({ code: await command.done, stderr: command.err.join('\n') }).toEqual({ code: 0, stderr: '' })
  return command.out.join('\n')
}

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'docs-cli-'))
  cleanup(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

/** The words of a shell command that has nothing but plain words and single quotes. */
const words = (line: string) => [...line.matchAll(/'([^']*)'|[^\s']+/g)].map((match) => match[1] ?? match[0])

/** Every CLI command of the doc's `sh` blocks. */
const commands = codeBlocks(doc)
  .filter((block) => block.language === 'sh')
  .flatMap((block) => block.code.split('\n'))
  .filter((line) => line.startsWith('bunx nitro-ui-debugger '))
  .map((line) => words(line.replace(/\s+#.*$/, '')).slice(2))

describe('docs/CLI.md', () => {
  it('shows commands that work', async () => {
    expect(commands.length).toBeGreaterThan(8)
    const fixture = await hubFixture()
    await emulator(fixture)
    for (const argv of commands) {
      const at = argv.indexOf('--out')
      const command = cli(fixture, at < 0 ? argv : argv.toSpliced(at + 1, 1, scratch()))
      if (argv[0] === 'watch') {
        await until(() => command.err.length > 0, `${argv.join(' ')} to start`)
        command.interrupt()
      }
      const code = await command.done
      expect({ argv, code, errors: code === 0 ? [] : command.err }).toEqual({ argv, code: 0, errors: [] })
    }
  })

  it('shows what devices and domains print', async () => {
    const fixture = await hubFixture()
    await iPhone(fixture)
    await emulator(fixture)
    expect(await output(fixture, ['devices'], true)).toBe(shown('devices.txt'))
    expect(JSON.parse(await output(fixture, ['devices']))).toEqual(JSON.parse(shown('devices.json')))
    expect(JSON.parse(await output(fixture, ['domains']))).toEqual(JSON.parse(shown('domains.json')))
    const several = cli(fixture, ['call', 'SampleSwiftKotlin.ping'])
    expect(await several.done).toBe(EXIT.device)
    expect(several.err.join('\n')).toBe(shown('several.txt'))
  })

  it('shows what call and watch print', async () => {
    const fixture = await hubFixture()
    const device: FakeDevice = await emulator(fixture)
    expect(await output(fixture, ['call', 'SampleSwiftKotlin.ping', '{"n":1}'])).toBe(shown('ping.json'))

    const out = scratch()
    const blob = await output(fixture, ['call', 'SampleSwiftKotlin.blob', '--out', out])
    expect(blob.replaceAll(out, '/path/to/blobs')).toBe(shown('blob.json'))

    const watching = cli(fixture, ['watch', 'SampleSwiftKotlin'])
    await until(() => watching.err.length > 0, 'watch to start')
    for (const seq of [1, 2]) device.emit('SampleSwiftKotlin.tick', { seq })
    await until(() => watching.out.length === 2, 'two events')
    watching.interrupt()
    expect(await watching.done).toBe(0)
    expect(watching.out.join('\n')).toBe(shown('watch.jsonl'))
    expect(doc).toContain(`watching SampleSwiftKotlin on ${device.key}`)
  })

  it('lists the exit codes the CLI uses', () => {
    const listed = [...doc.matchAll(/^\| (\d) \|/gm)].map((match) => Number(match[1]))
    expect(listed).toEqual(Object.values(EXIT))
  })
})

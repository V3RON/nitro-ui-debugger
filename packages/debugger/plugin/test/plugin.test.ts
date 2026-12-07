// The plugin: when it runs, who starts the hub, and what it injects (§7.1, §7.2, §7.6).
import { describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { rolldown } from 'rolldown'

import factory, { AGENT_PATH, createDebuggerPlugin, isDevServer, type PluginDependencies } from '../index'
import { cleanup } from './harness'

const DEV_SERVER = ['bun', '/app/node_modules/nitro-ui-bundler/src/dev.ts']
const context = { root: '/app', platform: 'ios', mode: 'development' } as const

function recording() {
  const started: { port: number | undefined; serviceName: string | undefined }[] = []
  const dependencies: Partial<PluginDependencies> = {
    argv: DEV_SERVER,
    shared: {},
    start: ({ port, serviceName }) => {
      started.push({ port, serviceName })
      return { port }
    },
  }
  return { started, dependencies }
}

/** Files under a temporary directory. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'ndbg-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  return root
}

describe('when the plugin runs', () => {
  it('is a no-op in production and when disabled', () => {
    const { started, dependencies } = recording()
    for (const plugin of [
      createDebuggerPlugin({}, dependencies)({ ...context, mode: 'production' }),
      createDebuggerPlugin({ enabled: false }, dependencies)(context),
    ]) {
      expect(plugin).toEqual({ name: 'nitro-ui-debugger' })
    }
    expect(started).toEqual([])
    expect(factory({ ...context, mode: 'production' })).toEqual({ name: 'nitro-ui-debugger' })
  })

  it('starts one hub per process, and only in the dev server', () => {
    const { started, dependencies } = recording()
    for (const argv of [
      ['bun', '/app/node_modules/nitro-ui-cli/src/cli.ts', 'bundle', '--xcode'],
      ['bun', '/app/node_modules/nitro-ui-cli/bin.js', 'bundle'],
      ['bun', '/app/my-nitro-ui-bundler/src/dev.ts'],
      ['bun'],
    ]) {
      const plugin = createDebuggerPlugin({}, { ...dependencies, argv })(context)
      // A Debug native build still gets the agent.
      expect(plugin.transform).toBeDefined()
    }
    expect(started).toEqual([])

    createDebuggerPlugin({ port: 9999 }, dependencies)(context)
    createDebuggerPlugin({ port: 9999 }, dependencies)({ ...context, platform: 'android' })
    expect(started).toEqual([{ port: 9999, serviceName: 'app' }])
  })

  it('recognises the dev server by argv[1], with either separator', () => {
    expect(isDevServer(['bun', 'C:\\app\\node_modules\\nitro-ui-bundler\\src\\dev.ts'])).toBe(true)
    expect(isDevServer(['bun', '/x/nitro-ui-bundler/src/dev.ts.bak'])).toBe(false)
  })

  it('rejects options of the wrong type', () => {
    for (const options of [{ port: '9230' }, { port: 0 }, { enabled: 'no' }, { logFile: 1 }, []]) {
      expect(() => createDebuggerPlugin(options)).toThrow('nitro-ui-debugger/plugin')
    }
  })
})

describe('injection', () => {
  const files = {
    'app/src/index.ts': "import { dependency } from '../../dep/src/index'\nimport './other/src/index'\nconsole.log('app entry', dependency)\n",
    'app/src/other/src/index.ts': "console.log('nested index')\n",
    'dep/src/index.ts': "export const dependency = 'dependency index'\n",
    'debugger/src/agent.ts': "console.log('agent runs', JSON.parse('__NITRO_UI_DEBUGGER_CONFIG__').port)\n",
  }

  async function build(options: unknown, input: (root: string) => string) {
    const root = project(files)
    const { dependencies } = recording()
    const transformed: string[] = []
    const plugin = createDebuggerPlugin(options, { ...dependencies, agentPath: join(root, 'debugger/src/agent.ts') })({
      ...context,
      root: join(root, 'app'),
    })
    const bundle = await rolldown({
      input: input(root),
      cwd: join(root, 'app'),
      plugins: [
        plugin,
        {
          name: 'record',
          transform(code, id) {
            if (code.includes('agent.ts')) transformed.push(id)
          },
        },
      ],
    })
    const { output } = await bundle.generate({ format: 'esm' })
    await bundle.close()
    return { code: output[0].code, transformed, root }
  }

  it('adds the agent to the exact entry only, with its config, and runs it first', async () => {
    const { code, transformed } = await build({ port: 9555 }, (root) => join(root, 'app/src/index.ts'))
    // Four modules are named like an entry; one is.
    expect(transformed).toHaveLength(1)
    expect(transformed[0]).toEndWith('/app/src/index.ts')
    expect(code.match(/agent runs/g)).toHaveLength(1)
    expect(code).toContain('{\\"port\\":9555}')
    expect(code).not.toContain('__NITRO_UI_DEBUGGER_CONFIG__')
    expect(code.indexOf('agent runs')).toBeLessThan(code.indexOf('dependency index'))
  })

  it('finds an entry given relative to the working directory', async () => {
    const { code } = await build({}, () => './src/index.ts')
    expect(code).toContain('agent runs')
    expect(code).toContain('{\\"port\\":9230}')
  })

  it("keeps the entry's line numbers", async () => {
    const root = project(files)
    const plugin = createDebuggerPlugin({}, recording().dependencies)(context) as any
    const entry = join(root, 'app/src/index.ts')
    plugin.options({ input: entry })
    const source = readFileSync(entry, 'utf8')
    const result = plugin.transform(source, entry)
    expect(result.code.split('\n')).toHaveLength(source.split('\n').length)
    expect(result.code.split('\n')[0]).toStartWith(`import ${JSON.stringify(AGENT_PATH)};import { dependency }`)
  })

  it('injects the path of src/agent.ts', () => {
    expect(AGENT_PATH).toEndWith('packages/debugger/src/agent.ts')
  })
})

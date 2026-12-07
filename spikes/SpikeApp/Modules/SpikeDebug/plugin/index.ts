// Spike: the debugger's Rolldown plugin. Starts the hub once per process and injects the agent into app.js.
import { appendFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { BundlerPluginFactory } from 'nitro-ui-bundler'
import { startHub, type HubOptions } from './hub'

type Options = HubOptions & { reloads?: number; reloadAfterMs?: number }

const shared = globalThis as typeof globalThis & {
  __spikeFactoryCalls?: number
  __spikeHub?: ReturnType<typeof startHub>
  __spikeReverseTimer?: ReturnType<typeof setInterval>
}

const agentPath = resolve(dirname(import.meta.path), '../src/agent.ts')

function note(logFile: string, event: Record<string, unknown>) {
  const line = JSON.stringify({ at: Date.now(), source: 'plugin', ...event })
  console.log(`[spike-plugin] ${line}`)
  appendFileSync(logFile, `${line}\n`)
}

function reverseAll(port: number, logFile: string) {
  const hub = shared.__spikeHub
  const adb = Bun.which('adb')
  if (adb === null) return
  const listed = Bun.spawnSync([adb, 'devices']).stdout.toString()
  const serials = listed.split('\n').slice(1).map((line) => line.split('\t')).filter((parts) => parts[1] === 'device').map((parts) => parts[0])
  for (const serial of serials) {
    // The device always dials localhost:<port>; each serial lands on its own host port.
    const hostPort = hub?.portFor(serial!) ?? port
    const result = Bun.spawnSync([adb, '-s', serial!, 'reverse', `tcp:${port}`, `tcp:${hostPort}`])
    note(logFile, { event: 'adb reverse', serial, devicePort: port, hostPort, exitCode: result.exitCode })
  }
}

const factory: BundlerPluginFactory = (context, rawOptions) => {
  const options = (rawOptions ?? {}) as Options
  const port = options.port ?? 9230
  const logFile = options.logFile ?? resolve(context.root, 'spike-hub.jsonl')
  shared.__spikeFactoryCalls = (shared.__spikeFactoryCalls ?? 0) + 1
  note(logFile, { event: 'factory', context, call: shared.__spikeFactoryCalls, argv: process.argv.slice(1), hubAlreadyRunning: shared.__spikeHub !== undefined })

  if (context.mode !== 'development') return { name: 'spike-debug-noop' }

  // Debug native builds also bundle in development mode, in a one-shot `nitro-ui bundle` process.
  // Only the long-lived dev server should own the hub.
  const oneShot = process.argv.includes('bundle')
  if (!oneShot && shared.__spikeHub === undefined) {
    try {
      shared.__spikeHub = startHub({ port, logFile })
    } catch (error) {
      note(logFile, { event: 'hub failed to start', error: String(error) })
    }
  }
  if (context.platform === 'android' && shared.__spikeReverseTimer === undefined) {
    reverseAll(port, logFile)
    // Devices can appear later; a real plugin would watch `adb track-devices` instead of polling.
    shared.__spikeReverseTimer = setInterval(() => reverseAll(port, logFile), 10_000)
    shared.__spikeReverseTimer.unref()
  }

  const config = JSON.stringify({ port, reloads: options.reloads ?? 3, reloadAfterMs: options.reloadAfterMs ?? 6000 })
  let entry: string | undefined
  return {
    name: 'spike-debug',
    options(input) {
      const value = input.input
      const first = typeof value === 'string' ? value : Array.isArray(value) ? value[0] : value ? Object.values(value)[0] : undefined
      entry = first === undefined ? undefined : resolve(context.root, first)
      note(logFile, { event: 'options', platform: context.platform, input: value, entry, oneShot })
    },
    buildStart() {
      note(logFile, { event: 'buildStart', platform: context.platform, watchMode: this.meta?.watchMode })
    },
    transform(code, id) {
      if (id === agentPath) return { code: code.replace("'__SPIKE_DEBUG_CONFIG__'", JSON.stringify(config)) }
      if (id === entry) {
        note(logFile, { event: 'inject', platform: context.platform, id })
        return { code: `import ${JSON.stringify(agentPath)}\n${code}` }
      }
      return null
    },
  }
}

export default factory

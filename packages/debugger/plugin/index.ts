/**
 * `nitro-ui-debugger/plugin`: starts the hub inside the dev server and injects the JS agent into the
 * app's entry (§7). A no-op in production.
 */

import { realpathSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import type { Logger } from 'nitro-ui-debugger-link'
import { DEFAULT_HUB_PORT } from 'nitro-ui-debugger-protocol'
import type { Plugin } from 'rolldown'

import { systemAdb } from './adb'
import { dnsSdAdvertiser } from './bonjour'
import { startHub, type Hub, type HubOptions } from './hub'
import { createLogger } from './log'

/** The options listed with the plugin in `app.json` (§7.6). */
export interface DebuggerPluginOptions {
  port?: number
  enabled?: boolean
  logFile?: string
}

/** What NitroUI 0.4.0 passes to a plugin factory (§7.1). */
export interface PluginContext {
  root: string
  platform: 'ios' | 'android' | undefined
  mode: 'development' | 'production'
}

export interface PluginDependencies {
  argv: readonly string[]
  /** Starts a hub with the real adb and Bonjour. */
  start: (options: HubOptions & { logger: Logger }) => Pick<Hub, 'port'>
  /** One per process: the iOS and Android factory calls share it. */
  shared: { hub?: Pick<Hub, 'port'> }
  agentPath: string
}

/**
 * The agent reads its config with `JSON.parse('__NITRO_UI_DEBUGGER_CONFIG__')`; the plugin replaces that
 * string literal with the JSON text of an {@link AgentConfig}.
 */
export const CONFIG_PLACEHOLDER = '__NITRO_UI_DEBUGGER_CONFIG__'

export interface AgentConfig {
  /** The hub's port; the host is the dev server's (§6.3). */
  port: number
}

export const AGENT_PATH = resolve(import.meta.dir, '../src/agent.ts')

const processHub: PluginDependencies['shared'] = {}

/** Only `nitro-ui start`'s server may own the hub: Debug native builds also run in development mode (§7.1). */
export function isDevServer(argv: readonly string[]): boolean {
  return /(^|\/)nitro-ui-bundler\/src\/dev\.ts$/.test(argv[1]?.replaceAll('\\', '/') ?? '')
}

function readOptions(value: unknown): DebuggerPluginOptions {
  if (value === undefined || value === null) return {}
  const fail = (reason: string): never => {
    throw new Error(`nitro-ui-debugger/plugin: ${reason}`)
  }
  if (typeof value !== 'object' || Array.isArray(value)) return fail('options must be an object')
  const { port, enabled, logFile } = value as Record<string, unknown>
  if (port !== undefined && !(Number.isInteger(port) && (port as number) > 0 && (port as number) < 65_536)) {
    fail('port must be a number from 1 to 65535')
  }
  if (enabled !== undefined && typeof enabled !== 'boolean') fail('enabled must be true or false')
  if (logFile !== undefined && typeof logFile !== 'string') fail('logFile must be a path')
  return value as DebuggerPluginOptions
}

/** A module id may be the path as given or with symlinks followed. */
function moduleIds(path: string): string[] {
  try {
    return [path, realpathSync(path)]
  } catch {
    return [path]
  }
}

export function createDebuggerPlugin(rawOptions?: unknown, dependencies: Partial<PluginDependencies> = {}) {
  const options = readOptions(rawOptions)
  const {
    argv = process.argv,
    shared = processHub,
    agentPath = AGENT_PATH,
    start = (hubOptions) => {
      const adb = systemAdb()
      if (adb === undefined) hubOptions.logger.info('adb not found: Android devices will not reach the hub')
      return startHub({ ...hubOptions, adb, advertiser: dnsSdAdvertiser(hubOptions.logger) })
    },
  } = dependencies

  return (context: PluginContext): Plugin => {
    if (context.mode === 'production' || options.enabled === false) return { name: 'nitro-ui-debugger' }

    const port = options.port ?? DEFAULT_HUB_PORT
    // SPEC-GAP: §7.6 doesn't say what a relative `logFile` is relative to. The app's root is used.
    const logger = createLogger({
      logFile: options.logFile === undefined ? undefined : resolve(context.root, options.logFile),
    })
    if (isDevServer(argv) && shared.hub === undefined) {
      shared.hub = start({ port, logger, serviceName: basename(context.root) })
    }

    const config: AgentConfig = { port }
    // The placeholder is a string literal in either quote style.
    const placeholders = [`'${CONFIG_PLACEHOLDER}'`, `"${CONFIG_PLACEHOLDER}"`]
    const literal = JSON.stringify(JSON.stringify(config))
    const agentIds = new Set(moduleIds(agentPath))
    let entryIds = new Set<string>()
    let injected = false

    return {
      name: 'nitro-ui-debugger',
      options(input) {
        const value = input.input
        const entries = value === undefined ? [] : typeof value === 'string' ? [value] : Object.values(value)
        // Match the exact module: other packages have entries with the same file name (§7.2).
        entryIds = new Set(entries.flatMap((entry) => moduleIds(resolve(input.cwd ?? process.cwd(), entry))))
        return null
      },
      transform(code, id) {
        if (agentIds.has(id)) {
          let replaced = code
          for (const placeholder of placeholders) replaced = replaced.replaceAll(placeholder, () => literal)
          return replaced === code ? null : { code: replaced, map: null }
        }
        if (!entryIds.has(id)) return null
        injected = true
        // On the entry's first line, so every line keeps its number and the source map stays valid.
        return { code: `import ${JSON.stringify(agentPath)};${code}`, map: null }
      },
      buildEnd(error) {
        if (error === undefined && !injected) logger.warn('the debugger agent was not injected: the entry was not seen')
      },
    }
  }
}

/** NitroUI calls the default export once per build with the context and the `app.json` options. */
export default function nitroUIDebugger(context: PluginContext, options?: unknown): Plugin {
  return createDebuggerPlugin(options)(context)
}

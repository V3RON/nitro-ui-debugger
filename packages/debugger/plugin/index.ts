import { realpathSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import type { Logger } from 'nitro-ui-debugger-link'
import { DEFAULT_HUB_PORT } from 'nitro-ui-debugger-protocol'
import type { Plugin } from 'rolldown'

import { systemAdb } from './adb'
import { dnsSdAdvertiser } from './bonjour'
import { startHub, type Hub, type HubOptions } from './hub'
import { createLogger } from './log'

export interface DebuggerPluginOptions {
  port?: number
  enabled?: boolean
  logFile?: string
}

export interface PluginContext {
  root: string
  platform: 'ios' | 'android' | undefined
  mode: 'development' | 'production'
}

export interface PluginDependencies {
  argv: readonly string[]
  start: (options: HubOptions & { logger: Logger }) => Pick<Hub, 'port'>
  shared: { hub?: Pick<Hub, 'port'> }
  agentPath: string
}

export const CONFIG_PLACEHOLDER = '__NITRO_UI_DEBUGGER_CONFIG__'

export interface AgentConfig {
  port: number
}

export const AGENT_PATH = resolve(import.meta.dir, '../src/agent.ts')

const processHub: PluginDependencies['shared'] = {}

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
    const logger = createLogger({
      logFile: options.logFile === undefined ? undefined : resolve(context.root, options.logFile),
    })
    if (isDevServer(argv) && shared.hub === undefined) {
      shared.hub = start({ port, logger, serviceName: basename(context.root) })
    }

    const config: AgentConfig = { port }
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
        return { code: `import ${JSON.stringify(agentPath)};${code}`, map: null }
      },
      buildEnd(error) {
        if (error === undefined && !injected) logger.warn('the debugger agent was not injected: the entry was not seen')
      },
    }
  }
}

export default function nitroUIDebugger(context: PluginContext, options?: unknown): Plugin {
  return createDebuggerPlugin(options)(context)
}

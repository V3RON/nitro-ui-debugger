import { appendFileSync } from 'node:fs'
import type { Logger } from 'nitro-ui-debugger-link'

const PREFIX = '[nitro-ui-debugger]'

/** Writes to the dev server console, and to `logFile` when set. `debug` goes to the file only. */
export function createLogger(options: { logFile?: string | undefined } = {}): Logger {
  let logFile = options.logFile

  const write = (level: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Record<string, unknown>) => {
    const line = fields === undefined ? message : `${message} ${JSON.stringify(fields)}`
    if (level !== 'debug') console[level](`${PREFIX} ${line}`)
    if (logFile === undefined) return
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${level} ${line}\n`)
    } catch (error) {
      logFile = undefined
      console.warn(`${PREFIX} cannot write the log file, so it is off: ${String(error)}`)
    }
  }

  const logger: Logger = {
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
    child: () => logger,
  }
  return logger
}

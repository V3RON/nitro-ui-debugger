export const EXIT = {
  ok: 0,
  failed: 1,
  device: 2,
  unreachable: 3,
  protocol: 4,
  timeout: 5,
} as const

export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

export class CliError extends Error {
  constructor(
    readonly exitCode: ExitCode,
    message: string,
  ) {
    super(message)
  }
}

export const usageError = (message: string, command?: string) =>
  new CliError(EXIT.failed, `${message}\nSee \`nitro-ui-debugger ${command ? `${command} ` : ''}--help\`.`)

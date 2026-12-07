/** One exit code per class of failure, so a script or an agent can tell them apart (docs/CLI.md). */
export const EXIT = {
  ok: 0,
  /** A bad command line, or something that failed on this machine, such as writing a blob. */
  failed: 1,
  /** No device, or more than one to choose from. */
  device: 2,
  /** The hub can't be reached, or it closed the connection. */
  unreachable: 3,
  /** The request came back with an error. */
  protocol: 4,
  /** No reply in time. */
  timeout: 5,
} as const

export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

/** A failure that ends the command: `message` goes to stderr as it is. */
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

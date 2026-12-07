#!/usr/bin/env bun
// `nitro-ui-debugger`, the command-line tool for the debugger's hub (docs/CLI.md).
import { EXIT } from './errors'
import { run } from './run'

function stdoutFailed(error: NodeJS.ErrnoException): never {
  // The reader went away, as in `watch … | head -n 1`: there is nobody left to tell.
  if (error.code === 'EPIPE') process.exit(EXIT.ok)
  process.stderr.write(`${error.message}\n`)
  process.exit(EXIT.failed)
}
// Node reports a failed write as an event, Bun only to the write's callback.
process.stdout.on('error', stdoutFailed)

const code = await run(process.argv.slice(2), {
  out: (line) =>
    new Promise((resolve) => {
      process.stdout.write(`${line}\n`, (error) => (error ? stdoutFailed(error) : resolve()))
    }),
  err: (line) => void process.stderr.write(`${line}\n`),
  isTTY: process.stdout.isTTY === true,
  interrupted: () =>
    new Promise((resolve) => {
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => resolve())
    }),
})
// Everything written has been flushed; don't wait for the socket to finish closing.
process.exit(code)

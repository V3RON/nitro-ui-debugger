#!/usr/bin/env bun
import { EXIT } from './errors'
import { run } from './run'

function stdoutFailed(error: NodeJS.ErrnoException): never {
  if (error.code === 'EPIPE') process.exit(EXIT.ok)
  process.stderr.write(`${error.message}\n`)
  process.exit(EXIT.failed)
}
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
process.exit(code)

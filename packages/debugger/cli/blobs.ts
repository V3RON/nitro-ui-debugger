// A message's blobs become files, and its `{ "channel": n }` references name them.
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { LinkChannelError, type LinkChannel } from 'nitro-ui-debugger-link'

import { CliError, EXIT } from './errors'

export type SavedBlob = { channel: number; file: string; byteLength: number }

export class BlobFiles {
  #directory: Promise<string> | undefined
  #count = 0

  /** `out` is where files go; without it, a new temporary folder, made when the first blob arrives. */
  constructor(private readonly out: string | undefined) {}

  /** Reads every channel to its end, at once, into `<method>-<n>.bin`. Files are never overwritten. */
  async save(method: string, channels: LinkChannel[]): Promise<SavedBlob[]> {
    try {
      return await Promise.all(channels.map((channel, index) => this.#saveOne(method, channel, index)))
    } catch (error) {
      channels.forEach((channel) => channel.abort())
      if (error instanceof CliError) throw error
      const reason = error instanceof Error ? error.message : String(error)
      if (error instanceof LinkChannelError) {
        const code = error.reason === 'closed' ? EXIT.unreachable : EXIT.protocol
        throw new CliError(code, `the bytes of ${method} did not all arrive: ${reason}`)
      }
      throw new CliError(EXIT.failed, `cannot save the bytes of ${method}: ${reason}`)
    }
  }

  async #saveOne(method: string, channel: LinkChannel, index: number): Promise<SavedBlob> {
    const directory = await (this.#directory ??= this.#makeDirectory())
    // A method name comes from the other side: nothing in it may reach outside the folder.
    const name = method.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100)
    let file: string
    let handle
    for (;;) {
      file = join(directory, `${name}-${++this.#count}.bin`)
      try {
        handle = await open(file, 'wx')
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    let byteLength = 0
    try {
      // A device stops a blob's other direction itself: reading to the end is all there is to do.
      const reader = channel.readable.getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        await handle.writeFile(value)
        byteLength += value.length
      }
    } catch (error) {
      await rm(file, { force: true })
      throw error
    } finally {
      await handle.close()
    }
    return { channel: index, file, byteLength }
  }

  async #makeDirectory(): Promise<string> {
    if (this.out === undefined) return mkdtemp(join(tmpdir(), 'nitro-ui-debugger-'))
    const directory = resolve(this.out)
    await mkdir(directory, { recursive: true })
    return directory
  }
}

/** `payload` with each `{ "channel": n }` replaced by `{ channel, file, byteLength }`, and the blobs it never named. */
export function nameFiles(payload: unknown, saved: SavedBlob[]): { payload: unknown; unnamed: SavedBlob[] } {
  if (saved.length === 0) return { payload, unnamed: [] }
  const named = new Set<SavedBlob>()
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk)
    if (typeof value !== 'object' || value === null) return value
    const entries = Object.entries(value)
    const [first] = entries
    if (entries.length === 1 && first![0] === 'channel' && Number.isInteger(first![1])) {
      const blob = saved[first![1] as number]
      if (blob !== undefined) {
        named.add(blob)
        return blob
      }
    }
    return Object.fromEntries(entries.map(([key, entry]) => [key, walk(entry)]))
  }
  const walked = walk(payload)
  return { payload: walked, unnamed: saved.filter((blob) => !named.has(blob)) }
}

import { LinkChannelError, type Clock, type LinkChannel } from 'nitro-ui-debugger-link'
import type { Peer } from './peer'

export const CHANNEL_OPEN_TIMEOUT_MS = 20_000

type Leg = { peer: Peer; channel: LinkChannel }
type Pair = readonly [Leg, Leg]

export class Relay {
  readonly #pairs = new Set<Pair>()

  constructor(readonly clock: Clock) {}

  get size(): number {
    return this.#pairs.size
  }

  accept(source: Peer, ids: readonly string[]): LinkChannel[] | undefined {
    const channels: LinkChannel[] = []
    for (const id of ids) {
      try {
        channels.push(source.link.acceptChannel(id))
      } catch (error) {
        source.logger.warn(`${source.label} named an unusable channel: ${String(error)}`)
        for (const channel of channels) channel.abort()
        this.discard(source, ids.slice(channels.length + 1))
        return undefined
      }
    }
    return channels
  }

  discard(source: Peer, ids: readonly string[] | undefined): void {
    for (const id of ids ?? []) {
      try {
        source.link.acceptChannel(id).abort()
      } catch {
      }
    }
  }

  async connect(
    source: Peer,
    inbound: readonly LinkChannel[],
    destination: Peer,
  ): Promise<{ ids: string[]; start: () => void; abort: () => void }> {
    const opened: LinkChannel[] = []
    const controller = new AbortController()
    const timer = this.clock.setTimer(CHANNEL_OPEN_TIMEOUT_MS, () =>
      controller.abort(new Error('no free channel on the destination')),
    )
    try {
      for (const _ of inbound) opened.push(await destination.link.openChannel({ signal: controller.signal }))
      if (source.closed || destination.closed) throw new Error('disconnected')
    } catch (error) {
      for (const channel of [...inbound, ...opened]) channel.abort()
      throw error
    } finally {
      this.clock.cancel(timer)
    }
    const pairs = inbound.map((channel, index): Pair => {
      const pair = [
        { peer: source, channel },
        { peer: destination, channel: opened[index]! },
      ] as const
      this.#pairs.add(pair)
      return pair
    })
    return {
      ids: opened.map((channel) => channel.id),
      start: () => {
        for (const pair of pairs) this.#pipe(pair)
      },
      abort: () => {
        for (const pair of pairs) this.#abort(pair, 'the message naming the channel was dropped')
      },
    }
  }

  abortFor(peer: Peer): void {
    for (const pair of this.#pairs) {
      const [a, b] = pair
      if (a.peer === peer || b.peer === peer) this.#abort(pair, 'the other side disconnected')
    }
  }

  #abort(pair: Pair, reason: string): void {
    this.#pairs.delete(pair)
    for (const { channel } of pair) channel.abort(reason)
  }

  #pipe(pair: Pair): void {
    const [a, b] = pair
    const failed = (error: unknown) => {
      if (error instanceof LinkChannelError && error.reason === 'stopped') return
      a.channel.abort()
      b.channel.abort()
    }
    void Promise.all([
      a.channel.readable.pipeTo(b.channel.writable).catch(failed),
      b.channel.readable.pipeTo(a.channel.writable).catch(failed),
    ]).finally(() => this.#pairs.delete(pair))
  }
}

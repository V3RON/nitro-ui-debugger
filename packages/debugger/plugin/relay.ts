/** Binary channels through the hub: accept on one link, open on the other, pipe both ways (§5.5). */

import { LinkChannelError, type Clock, type LinkChannel } from 'nitro-ui-debugger-link'
import type { Peer } from './peer'

/** How long a message may wait for one of the 64 channel slots on its destination link. */
export const CHANNEL_OPEN_TIMEOUT_MS = 20_000

type Leg = { peer: Peer; channel: LinkChannel }
type Pair = readonly [Leg, Leg]

export class Relay {
  /** The hub's own (link, channel) <-> (link, channel) map: numbers and ids are unique per link only. */
  readonly #pairs = new Set<Pair>()

  constructor(readonly clock: Clock) {}

  get size(): number {
    return this.#pairs.size
  }

  /**
   * Accepts the channels a message names. Call it from the message's own handler: their `OPEN`s are
   * already there. Undefined if one is unknown, in which case the others are aborted.
   */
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

  /** Frees channels of a message that goes nowhere, so the sender learns now instead of in 30 s. */
  discard(source: Peer, ids: readonly string[] | undefined): void {
    for (const id of ids ?? []) {
      try {
        source.link.acceptChannel(id).abort()
      } catch {
        // never opened, or already ended
      }
    }
  }

  /**
   * Opens the matching channels on `destination`. Returns their ids, in order, and what to do with these
   * channels once the message naming them is queued (`start`) or could not be sent after all (`abort`).
   */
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
      // why: a source that already stopped or ended its channel makes a pipe send STOP and END at once, and a
      // peer that gets both before the message naming the channel forgets it before it can accept it.
      start: () => {
        for (const pair of pairs) this.#pipe(pair)
      },
      abort: () => {
        for (const pair of pairs) this.#abort(pair, 'the message naming the channel was dropped')
      },
    }
  }

  /** Aborts the other leg of every relayed channel of a peer that left. */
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
      // `stopped` means a reader cancelled its direction; the other direction goes on.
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

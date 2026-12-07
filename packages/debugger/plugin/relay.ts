/** Binary channels through the hub: accept on one link, open on the other, pipe both ways (§5.5). */

import { LinkChannelError, type Clock, type LinkChannel } from 'nitro-ui-debugger-link'
import type { Peer } from './peer'

/** How long a message may wait for one of the 64 channel slots on its destination link. */
export const CHANNEL_OPEN_TIMEOUT_MS = 20_000

type Leg = { peer: Peer; channel: LinkChannel }

export class Relay {
  /** The hub's own (link, channel) <-> (link, channel) map: numbers and ids are unique per link only. */
  readonly #pairs = new Set<readonly [Leg, Leg]>()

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

  /** Opens and pipes the matching channels on `destination`; returns their ids, in order. */
  async connect(source: Peer, inbound: readonly LinkChannel[], destination: Peer): Promise<string[]> {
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
    return inbound.map((channel, index) => {
      const outbound = opened[index]!
      this.#pipe({ peer: source, channel }, { peer: destination, channel: outbound })
      return outbound.id
    })
  }

  /** Aborts the other leg of every relayed channel of a peer that left. */
  abortFor(peer: Peer): void {
    for (const pair of this.#pairs) {
      const [a, b] = pair
      if (a.peer !== peer && b.peer !== peer) continue
      this.#pairs.delete(pair)
      a.channel.abort('the other side disconnected')
      b.channel.abort('the other side disconnected')
    }
  }

  #pipe(a: Leg, b: Leg): void {
    const pair = [a, b] as const
    this.#pairs.add(pair)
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

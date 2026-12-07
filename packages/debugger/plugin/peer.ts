/** One accepted socket: its link, heartbeat state, bounded JSON queue and the requests it owes a reply to. */

import type { ServerWebSocket } from 'bun'
import type { LinkConnection, Logger, TimerHandle } from 'nitro-ui-debugger-link'
import type { BunServerTransport } from 'nitro-ui-debugger-link/bun'
import type { ErrorCode, ErrorObject } from 'nitro-ui-debugger-protocol'
import type { DeviceState } from './device-state'

export type Role = 'device' | 'tool'
export type SocketData = { role: Role }

/** A request the hub sent to a peer and has no reply for yet. */
export type Pending = {
  method: string
  timer: TimerHandle
  /** Who gets the reply; undefined when the hub asked, or the requester left. */
  from: Peer | undefined
  fromId: number | undefined
  /** Runs once when the request ends, however it ends. */
  done: ((error?: ErrorObject) => void) | undefined
}

/** Room above the queue bound for error replies and device state, which tools cannot do without. */
export const RESERVED_QUEUE_BYTES = 1024 * 1024

export class Peer {
  closed = false
  /** the hub's request ids on this link */
  nextId = 1
  readonly pending = new Map<number, Pending>()
  /** per destination, the tail of the forwards from this peer that are still opening channels */
  readonly chains = new Map<Peer, Promise<void>>()
  awaitingPong = false
  missedPongs = 0
  #queued = 0
  #dropped = 0

  constructor(
    readonly role: Role,
    readonly socket: ServerWebSocket<SocketData>,
    readonly transport: BunServerTransport,
    readonly link: LinkConnection,
    readonly maxQueuedBytes: number,
    readonly logger: Logger,
  ) {}

  get label(): string {
    return this.role
  }

  /** For the hub's own messages. Forwarded ones go through {@link sendText}, never through here (§7.4). */
  send(message: object, priority: 'normal' | 'reserved' = 'normal'): boolean {
    return this.sendText(JSON.stringify(message), priority)
  }

  /**
   * Text has no flow control (§5.5), so the hub counts what the peer has not acknowledged and drops past
   * the bound. `reserved` messages may use the room above it. Returns false when the message was dropped.
   */
  sendText(text: string, priority: 'normal' | 'reserved' = 'normal'): boolean {
    if (this.closed) return false
    const bytes = Buffer.byteLength(text)
    const limit = this.maxQueuedBytes + (priority === 'reserved' ? RESERVED_QUEUE_BYTES : 0)
    if (this.#queued + bytes > limit) {
      if (this.#dropped === 0) {
        this.logger.warn(`${this.label} is reading too slowly: ${this.#queued} bytes queued, dropping messages`)
      }
      this.#dropped += 1
      return false
    }
    if (this.#dropped > 0 && this.#queued <= this.maxQueuedBytes / 2) {
      this.logger.warn(`${this.label} caught up after ${this.#dropped} dropped messages`)
      this.#dropped = 0
    }
    this.#queued += bytes
    const release = () => {
      this.#queued -= bytes
    }
    this.link.write(text).then(release, release)
    return true
  }

  reply(id: number, result: unknown): void {
    this.send({ id, result }, 'reserved')
  }

  fail(id: number, code: ErrorCode, message: string): void {
    this.send({ id, error: { code, message } }, 'reserved')
  }
}

export class DevicePeer extends Peer {
  /** Set by a valid `Device.hello`. */
  session: { key: string; baseKey: string; state: DeviceState } | undefined
  /** Set when a newer connection takes this one's key. */
  replaced = false

  override get label(): string {
    if (this.session === undefined) return 'device'
    return `device ${this.session.state.hello.identity.name} (${this.session.key})`
  }
}

export class ToolPeer extends Peer {
  name: string | undefined
  /** domains this tool serves for devices */
  readonly domains = new Set<string>()

  override get label(): string {
    return this.name === undefined ? 'tool' : `tool ${this.name}`
  }
}

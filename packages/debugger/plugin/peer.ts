import type { ServerWebSocket } from 'bun'
import type { LinkConnection, Logger, TimerHandle } from 'nitro-ui-debugger-link'
import type { BunServerTransport } from 'nitro-ui-debugger-link/bun'
import type { ErrorCode, ErrorObject } from 'nitro-ui-debugger-protocol'
import type { DeviceState } from './device-state'

export type Role = 'device' | 'tool'
export type SocketData = { role: Role }

export type Pending = {
  method: string
  timer: TimerHandle
  from: Peer | undefined
  fromId: number | undefined
  done: ((error?: ErrorObject) => void) | undefined
}

export const RESERVED_QUEUE_BYTES = 1024 * 1024

export class Peer {
  closed = false
  nextId = 1
  readonly pending = new Map<number, Pending>()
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

  send(message: object, priority: 'normal' | 'reserved' = 'normal'): boolean {
    return this.sendText(JSON.stringify(message), priority)
  }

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
  session: { key: string; baseKey: string; state: DeviceState } | undefined
  replaced = false

  override get label(): string {
    if (this.session === undefined) return 'device'
    return `device ${this.session.state.hello.identity.name} (${this.session.key})`
  }
}

export class ToolPeer extends Peer {
  name: string | undefined
  readonly domains = new Set<string>()

  override get label(): string {
    return this.name === undefined ? 'tool' : `tool ${this.name}`
  }
}

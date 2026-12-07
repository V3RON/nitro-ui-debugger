// The CLI's connection to the hub's `/tool` endpoint (docs/PROTOCOL.md).
import { createLink, SystemClock, type LinkChannel, type LinkConnection, type Logger } from 'nitro-ui-debugger-link'
import { BunClientTransport } from 'nitro-ui-debugger-link/bun'
import { validateMessage, type EventMessage } from 'nitro-ui-debugger-protocol'

import { CliError, EXIT } from './errors'

export type Reply = { result: unknown; channels: LinkChannel[] }

type Pending = { resolve: (reply: Reply) => void; reject: (error: Error) => void }

// A failure reaches the user as the error of the request or channel it breaks.
const silent: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent }

const closedByHub = () => new CliError(EXIT.unreachable, 'the hub closed the connection')

export class HubClient {
  /** Receives events. Whoever sets it owns their channels: read them or abort them. */
  onEvent: (event: EventMessage, channels: LinkChannel[]) => void = (_event, channels) =>
    channels.forEach((channel) => channel.abort())
  /** Resolves when the connection ends, whichever side ended it. */
  readonly closed: Promise<void>
  readonly #pending = new Map<number, Pending>()
  #nextId = 1

  private constructor(private readonly link: LinkConnection) {
    // Attach at once: this is the only reader of the socket's text frames.
    link.onData((text) => this.#receive(text))
    this.closed = new Promise((resolve) => {
      link.onClose(() => {
        for (const { reject } of this.#pending.values()) reject(closedByHub())
        this.#pending.clear()
        resolve()
      })
    })
  }

  static async connect(url: string, timeoutMs: number): Promise<HubClient> {
    const unreachable = new CliError(
      EXIT.unreachable,
      `cannot reach the hub at ${url}. It runs inside \`nitro-ui start\`, from the first time an app loads.`,
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    const opening = BunClientTransport.connect(url)
    const late = new Promise<never>((_, reject) => void (timer = setTimeout(() => reject(unreachable), timeoutMs)))
    try {
      const transport = await Promise.race([opening, late])
      return new HubClient(createLink(transport, { end: 'worker', clock: new SystemClock(), logger: silent }))
    } catch {
      // A socket that opens after the deadline is nobody's.
      void opening.then((transport) => transport.close()).catch(() => {})
      throw unreachable
    } finally {
      clearTimeout(timer)
    }
  }

  /** `device` is a device key; leave it out for `Hub.*`. An error reply rejects with its `code: message`. */
  request(method: string, params?: unknown, device?: string): Promise<Reply> {
    if (this.link.closed) return Promise.reject(closedByHub())
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject })
      void this.link.write(JSON.stringify({ id, method, params, device }))
    })
  }

  close(): Promise<void> {
    return this.link.close()
  }

  #receive(text: string): void {
    let parsed
    try {
      parsed = validateMessage(JSON.parse(text))
    } catch {
      return
    }
    if (!parsed.ok) return
    const { kind, message } = parsed.value
    // Channels have to be accepted here, as the message arrives.
    const channels = (message.channels ?? []).flatMap((id) => {
      try {
        return [this.link.acceptChannel(id)]
      } catch {
        return []
      }
    })
    if (kind === 'event') return this.onEvent(message, channels)
    // The CLI serves no domain, so the hub sends it no requests.
    if (kind === 'request') return channels.forEach((channel) => channel.abort())
    const pending = this.#pending.get(message.id)
    this.#pending.delete(message.id)
    if (pending === undefined || message.error !== undefined) channels.forEach((channel) => channel.abort())
    if (pending === undefined) return
    if (message.error === undefined) return pending.resolve({ result: message.result, channels })
    const { code, message: reason } = message.error
    pending.reject(new CliError(code === 'Timeout' ? EXIT.timeout : EXIT.protocol, `${code}: ${reason}`))
  }
}

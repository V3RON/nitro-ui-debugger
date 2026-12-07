// A small client for the hub's `/tool` endpoint, for tools written in TypeScript on Bun.
import { createLink, SystemClock, type LinkChannel, type Logger } from 'nitro-ui-debugger-link'
import { BunClientTransport } from 'nitro-ui-debugger-link/bun'
import type { ErrorObject, EventMessage, Message, RequestMessage } from 'nitro-ui-debugger-protocol'

export type Reply = { result: unknown; channels: LinkChannel[] }

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: (message) => console.warn(message),
  error: (message) => console.error(message),
  child: () => logger,
}

export class RequestError extends Error {
  constructor(
    method: string,
    readonly code: ErrorObject['code'],
    detail: string,
  ) {
    super(`${method}: ${code}: ${detail}`)
  }
}

export async function connectTool(url = 'ws://127.0.0.1:9230/tool') {
  const transport = await BunClientTransport.connect(url)
  const link = createLink(transport, { end: 'worker', clock: new SystemClock(), logger })

  type Waiting = { method: string; resolve: (reply: Reply) => void; reject: (error: Error) => void }
  const waiting = new Map<number, Waiting>()
  const eventListeners = new Set<(event: EventMessage) => void>()
  const served = new Map<string, (request: RequestMessage) => unknown>()
  let nextId = 1

  const send = (message: object) => void link.write(JSON.stringify(message))

  // Attach one listener, at once: it is the only reader of the socket's text frames.
  link.onData((text) => {
    const message = JSON.parse(text) as Message
    // Accept channels here, as the message arrives. An unaccepted channel is reset after 30 s.
    const channels = (message.channels ?? []).map((id) => link.acceptChannel(id))

    if (!('method' in message)) {
      const pending = waiting.get(message.id)
      waiting.delete(message.id)
      if (pending === undefined) return channels.forEach((channel) => channel.abort())
      if (message.error === undefined) pending.resolve({ result: message.result, channels })
      else pending.reject(new RequestError(pending.method, message.error.code, message.error.message))
      return
    }

    // This client takes no channels from events or from a device's requests.
    channels.forEach((channel) => channel.abort())
    if (!('id' in message)) return eventListeners.forEach((listener) => listener(message))

    // A request from a device, for a domain this tool registered.
    const handler = served.get(message.method.slice(0, message.method.indexOf('.')))
    try {
      if (handler === undefined) throw new Error(`no handler for ${message.method}`)
      send({ id: message.id, result: handler(message) })
    } catch (error) {
      send({ id: message.id, error: { code: 'Internal', message: String(error) } })
    }
  })

  link.onClose(() => {
    for (const { method, reject } of waiting.values()) reject(new Error(`${method}: the hub closed the connection`))
    waiting.clear()
  })

  /** `device` is a `deviceKey`. Leave it out for `Hub.*` methods. */
  function request(method: string, params?: unknown, device?: string): Promise<Reply> {
    const id = nextId++
    return new Promise((resolve, reject) => {
      waiting.set(id, { method, resolve, reject })
      send({ id, method, params, device })
    })
  }

  return {
    request,
    /** Sends an event to a device. Native modules there can subscribe to it. */
    emit(method: string, params: unknown, device: string) {
      send({ method, params, device })
    },
    onEvent(listener: (event: EventMessage) => void) {
      eventListeners.add(listener)
      return () => void eventListeners.delete(listener)
    },
    /** Answers `<domain>.*` requests that devices make. */
    async serve(domain: string, handler: (request: RequestMessage) => unknown) {
      served.set(domain, handler)
      await request('Hub.registerDomain', { name: domain })
    },
    close: () => link.close(),
  }
}

export type Tool = Awaited<ReturnType<typeof connectTool>>

/** Reads a channel to its end. */
export async function readChannel(channel: LinkChannel): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  const reader = channel.readable.getReader()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  // Leave `channel.writable` alone: the device already stopped it, so closing it would reject.
  return Buffer.concat(chunks)
}

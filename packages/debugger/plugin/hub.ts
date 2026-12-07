import { createLink, type Clock, type Logger } from 'nitro-ui-debugger-link'
import { bunWebSocketHandlers, type BunServerTransport } from 'nitro-ui-debugger-link/bun'
import {
  CLOSE_MESSAGE_TOO_BIG,
  CLOSE_VERSION_MISMATCH,
  DEFAULT_HUB_PORT,
  DEVICE_PATH,
  DEVICE_REQUEST_TIMEOUT_MS,
  DOMAIN_NAME_PATTERN,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_MAX_MISSED_PONGS,
  JS_REQUEST_TIMEOUT_MS,
  LINK_VERSION,
  MAX_FRAME_BYTES,
  MAX_JSON_MESSAGE_BYTES,
  parseMessage,
  PROTOCOL_VERSION,
  REQUEST_TIMEOUT_MS,
  RESERVED_DOMAINS,
  TOOL_PATH,
  validateHello,
} from 'nitro-ui-debugger-protocol'
import type {
  ErrorCode,
  ErrorObject,
  EventMessage,
  RequestMessage,
  ResponseMessage,
} from 'nitro-ui-debugger-protocol'
import { deviceKey } from 'nitro-ui-debugger-protocol/device-key'
import type { Server, ServerWebSocket } from 'bun'

import { reverseForDevices, type AdbRunner } from './adb'
import type { Advertiser } from './bonjour'
import { unrefClock } from './clock'
import { DeviceState } from './device-state'
import { createLogger } from './log'
import { DevicePeer, Peer, RESERVED_QUEUE_BYTES, ToolPeer, type SocketData } from './peer'
import { Relay } from './relay'
import { rewriteEnvelope, type EnvelopeChanges } from './rewrite'

export interface HubOptions {
  port?: number
  hostname?: string
  logger?: Logger
  clock?: Clock
  adb?: AdbRunner | undefined
  advertiser?: Advertiser | undefined
  serviceName?: string
  heartbeatIntervalMs?: number
  maxQueuedJsonBytes?: number
  maxRememberedProcesses?: number
}

export interface Hub {
  readonly port: number | undefined
  readonly ready: Promise<number>
  readonly relayedChannels: number
  stop(): Promise<void>
}

const RETRY_DELAY_MS = 2_000
const MAX_QUEUED_JSON_BYTES = 8 * 1024 * 1024
const MAX_REMEMBERED_PROCESSES = 256
const CLOSE_GOING_AWAY = 1001
const CLOSE_PROTOCOL_ERROR = 1002
const BROADCAST_DOMAINS = new Set(['Device', 'Target', 'Hub'])
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

type Subscription = {
  readonly tools: Set<ToolPeer>
  waiting: { tool: ToolPeer; id: number }[] | undefined
}

export function isAllowedOrigin(origin: string | null): boolean {
  if (origin === null) return true
  try {
    return LOCAL_HOSTS.has(new URL(origin).hostname)
  } catch {
    return false
  }
}

function split(method: string): [domain: string, name: string] {
  const dot = method.indexOf('.')
  return [method.slice(0, dot), method.slice(dot + 1)]
}

const keyRank = (key: string) => Number(key.split('#')[1] ?? 1)

export function startHub(options: HubOptions = {}): Hub {
  return new HubServer(options)
}

class HubServer implements Hub {
  readonly ready: Promise<number>
  readonly #options: HubOptions
  readonly #logger: Logger
  readonly #clock: Clock
  readonly #relay: Relay
  readonly #peers = new Set<Peer>()
  readonly #peersBySocket = new WeakMap<ServerWebSocket<SocketData>, Peer>()
  readonly #devices = new Map<string, DevicePeer>()
  readonly #tools = new Set<ToolPeer>()
  readonly #toolDomains = new Map<string, ToolPeer>()
  readonly #subscriptions = new Map<string, Map<string, Subscription>>()
  readonly #movedKeys = new Map<string, string>()
  readonly #processes = new Map<string, { key: string; replacedAt?: number | undefined }>()
  readonly #heartbeatIntervalMs: number
  #server: Server<SocketData> | undefined
  #adb: { stop(): void } | undefined
  #advertisement: { stop(): void } | undefined
  #timers: { heartbeat?: ReturnType<Clock['setTimer']>; retry?: ReturnType<Clock['setTimer']> } = {}
  #stopped = false
  #resolveReady!: (port: number) => void

  constructor(options: HubOptions) {
    this.#options = options
    this.#logger = options.logger ?? createLogger()
    this.#clock = options.clock ?? unrefClock
    this.#relay = new Relay(this.#clock)
    this.#heartbeatIntervalMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS
    this.ready = new Promise((resolve) => {
      this.#resolveReady = resolve
    })
    this.#listen(true)
  }

  get port(): number | undefined {
    return this.#server?.port
  }

  get relayedChannels(): number {
    return this.#relay.size
  }

  async stop(): Promise<void> {
    if (this.#stopped) return
    this.#stopped = true
    for (const timer of Object.values(this.#timers)) this.#clock.cancel(timer)
    this.#adb?.stop()
    this.#advertisement?.stop()
    for (const peer of [...this.#peers]) this.#close(peer, CLOSE_GOING_AWAY, 'the hub stopped')
    const server = this.#server
    this.#server = undefined
    await new Promise((resolve) => setTimeout(resolve, 10))
    void server?.stop(true)
  }

  #listen(first: boolean): void {
    const port = this.#options.port ?? DEFAULT_HUB_PORT
    try {
      this.#server = this.#serve(port)
    } catch (error) {
      const message = `cannot listen on port ${port}, retrying every ${RETRY_DELAY_MS / 1000} s: ${
        error instanceof Error ? error.message : String(error)
      }`
      if (first) this.#logger.warn(message)
      else this.#logger.debug(message)
      this.#timers.retry = this.#clock.setTimer(RETRY_DELAY_MS, () => this.#listen(false))
      return
    }
    this.#server.unref()
    const listening = this.#server.port as number
    this.#logger.info(`hub listening on port ${listening}`)
    if (this.#options.adb !== undefined) {
      this.#adb = reverseForDevices(this.#options.adb, listening, this.#logger, this.#clock)
    }
    this.#advertisement = this.#options.advertiser?.(this.#options.serviceName ?? 'nitro-ui-debugger', listening)
    this.#beatLater()
    this.#resolveReady(listening)
  }

  #serve(port: number): Server<SocketData> {
    const handlers = bunWebSocketHandlers<SocketData>((transport, socket) => this.#accept(transport, socket))
    const maxQueued = this.#options.maxQueuedJsonBytes ?? MAX_QUEUED_JSON_BYTES
    const hostname = this.#options.hostname
    return Bun.serve<SocketData>({
      port,
      ...(hostname === undefined ? {} : { hostname }),
      fetch: (request, server) => {
        const { pathname } = new URL(request.url)
        if (pathname !== DEVICE_PATH && pathname !== TOOL_PATH) return new Response('Not found', { status: 404 })
        const role = pathname === TOOL_PATH ? 'tool' : 'device'
        const origin = request.headers.get('origin')
        if (!isAllowedOrigin(origin)) {
          this.#logger.warn(`refused a ${role} from origin ${origin}`)
          return new Response('Forbidden origin', { status: 403 })
        }
        if (server.upgrade(request, { data: { role } })) return undefined
        return new Response('Expected a WebSocket', { status: 426 })
      },
      websocket: {
        ...handlers,
        message: (socket, message) => {
          const tooBig =
            typeof message === 'string'
              ? message.length * 3 > MAX_FRAME_BYTES && Buffer.byteLength(message) > MAX_FRAME_BYTES
              : message.byteLength > MAX_FRAME_BYTES
          if (!tooBig) return handlers.message(socket, message)
          const peer = this.#peersBySocket.get(socket)
          if (peer === undefined || peer.closed) return
          this.#logger.warn(`${peer.label} sent a frame over ${MAX_FRAME_BYTES} bytes`)
          this.#close(peer, CLOSE_MESSAGE_TOO_BIG, 'message too big')
        },
        maxPayloadLength: 4 * MAX_FRAME_BYTES,
        backpressureLimit: maxQueued + RESERVED_QUEUE_BYTES + MAX_FRAME_BYTES,
        idleTimeout: 0,
      },
    })
  }

  #accept(transport: BunServerTransport, socket: ServerWebSocket<SocketData>): void {
    const link = createLink(transport, { end: 'gateway', clock: this.#clock, logger: this.#logger })
    const maxQueued = this.#options.maxQueuedJsonBytes ?? MAX_QUEUED_JSON_BYTES
    const Kind = socket.data.role === 'tool' ? ToolPeer : DevicePeer
    const peer = new Kind(socket.data.role, socket, transport, link, maxQueued, this.#logger)
    this.#peers.add(peer)
    this.#peersBySocket.set(socket, peer)
    if (peer instanceof ToolPeer) this.#tools.add(peer)
    transport.onPong(() => {
      peer.awaitingPong = false
      peer.missedPongs = 0
    })
    link.onData((text) => {
      if (peer.closed) return
      try {
        if (peer instanceof DevicePeer) this.#onDeviceText(peer, text)
        else this.#onToolText(peer as ToolPeer, text)
      } catch (error) {
        this.#logger.error(`failed to handle a message from ${peer.label}: ${String(error)}`)
      }
    })
    link.onError((error) => this.#logger.warn(`${peer.label}: ${error.message}`))
    link.onClose(() => this.#drop(peer))
  }

  #beatLater(): void {
    this.#timers.heartbeat = this.#clock.setTimer(this.#heartbeatIntervalMs, () => {
      for (const peer of [...this.#peers]) this.#beat(peer)
      if (!this.#stopped) this.#beatLater()
    })
  }

  #beat(peer: Peer): void {
    if (peer.awaitingPong) peer.missedPongs += 1
    if (peer.missedPongs >= HEARTBEAT_MAX_MISSED_PONGS) {
      this.#logger.warn(`${peer.label} missed ${peer.missedPongs} pongs, closing`)
      this.#terminate(peer)
      return
    }
    peer.awaitingPong = true
    peer.transport.heartbeat()
  }

  #close(peer: Peer, code: number, reason: string): void {
    peer.socket.close(code, reason)
    this.#drop(peer)
  }

  #terminate(peer: Peer): void {
    peer.socket.terminate()
    this.#drop(peer)
    void peer.link.close()
  }

  #drop(peer: Peer): void {
    if (peer.closed) return
    peer.closed = true
    this.#peers.delete(peer)

    for (const [id, pending] of [...peer.pending]) {
      this.#settle(peer, id, { code: 'TargetUnavailable', message: `${peer.role} disconnected` })
      if (pending.from !== undefined && pending.fromId !== undefined) {
        pending.from.fail(pending.fromId, 'TargetUnavailable', `the ${peer.role} disconnected`)
      }
    }
    for (const other of this.#peers) {
      for (const [id, pending] of other.pending) {
        if (pending.from !== peer) continue
        pending.from = undefined
        if (pending.done === undefined) this.#settle(other, id)
      }
    }
    this.#relay.abortFor(peer)

    if (peer instanceof ToolPeer) this.#dropTool(peer)
    else if (peer instanceof DevicePeer) this.#dropDevice(peer)
  }

  #dropTool(tool: ToolPeer): void {
    this.#tools.delete(tool)
    for (const domain of tool.domains) this.#toolDomains.delete(domain)
    for (const [key, domains] of this.#subscriptions) {
      for (const [domain, subscription] of domains) {
        if (!subscription.tools.delete(tool) || subscription.tools.size > 0) continue
        domains.delete(domain)
        const device = this.#devices.get(key)
        if (device !== undefined) this.#ask(device, `${domain}.disable`)
      }
    }
    if (tool.name !== undefined) this.#logger.info(`${tool.label} disconnected`)
  }

  #dropDevice(device: DevicePeer): void {
    const session = device.session
    if (session === undefined || this.#devices.get(session.key) !== device) return
    this.#devices.delete(session.key)
    this.#logger.info(`${device.label} disconnected`)
    this.#announceRemoved(session.key)
    if (device.replaced || this.#stopped) return

    const { processId } = session.state.hello
    const heir = this.#socketsOf(session.baseKey, processId).at(-1)
    if (heir !== undefined) this.#handOver(session.key, heir)
    this.#remember(processId, heir?.session!.key ?? session.key)
  }

  #handOver(leftKey: string, heir: DevicePeer): void {
    const session = heir.session!
    const heirKey = session.key
    const enabled = new Set(this.#subscriptions.get(heirKey)?.keys())
    const takesKey = keyRank(leftKey) < keyRank(heirKey)
    const key = takesKey ? leftKey : heirKey
    if (takesKey) {
      this.#devices.delete(heirKey)
      session.key = key
      this.#devices.set(key, heir)
      this.#logger.info(`${heir.label} takes its key back from ${heirKey}`)
      this.#announceRemoved(heirKey)
    }
    const movedFrom = takesKey ? heirKey : leftKey
    this.#moveSubscriptions(movedFrom, key)
    this.#movedKeys.delete(movedFrom)
    this.#movedKeys.set(movedFrom, key)
    if (this.#movedKeys.size > 256) this.#movedKeys.delete(this.#movedKeys.keys().next().value!)
    for (const [domain, subscription] of this.#subscriptions.get(key) ?? []) {
      if (!enabled.has(domain) && subscription.tools.size > 0) this.#ask(heir, `${domain}.enable`)
    }
    if (takesKey) this.#announceAdded(heir)
  }

  #moveSubscriptions(fromKey: string, toKey: string): void {
    const source = this.#subscriptions.get(fromKey)
    if (source === undefined) return
    this.#subscriptions.delete(fromKey)
    const domains = this.#subscriptions.get(toKey) ?? new Map<string, Subscription>()
    this.#subscriptions.set(toKey, domains)
    for (const [domain, moved] of source) {
      const existing = domains.get(domain)
      if (existing === undefined) {
        domains.set(domain, moved)
        continue
      }
      const [kept, merged] = moved.waiting === undefined ? [existing, moved] : [moved, existing]
      for (const tool of merged.tools) kept.tools.add(tool)
      domains.set(domain, kept)
    }
  }

  #request(
    from: Peer | undefined,
    destination: Peer,
    message: Omit<RequestMessage, 'id'> & { id?: number | undefined },
    text: string,
    timeoutMs: number,
    done?: (error?: ErrorObject) => void,
  ): void {
    const id = destination.nextId++
    const { id: fromId, method } = message
    const timer = this.#clock.setTimer(timeoutMs, () => {
      const pending = destination.pending.get(id)
      const error: ErrorObject = { code: 'Timeout', message: `${method} got no reply in ${timeoutMs} ms` }
      if (!this.#settle(destination, id, error)) return
      if (pending?.from !== undefined && pending.fromId !== undefined) {
        pending.from.fail(pending.fromId, error.code, error.message)
      }
    })
    destination.pending.set(id, { method, timer, from, fromId, done })
    const outbound = this.#readdress(from, destination, text, { id })
    this.#forward(from, destination, outbound, message.channels, (code, reason) => {
      if (!this.#settle(destination, id, { code, message: reason })) return
      if (from !== undefined && fromId !== undefined) from.fail(fromId, code, reason)
    })
  }

  #ask(device: DevicePeer, method: `${string}.${string}`): void {
    const text = JSON.stringify({ id: 0, method })
    this.#request(undefined, device, { method }, text, this.#timeoutFor(device, method), (error) => {
      if (error !== undefined) this.#logger.debug(`${method} on ${device.label} failed: ${error.message}`)
    })
  }

  #settle(destination: Peer, id: number, error?: ErrorObject): boolean {
    const pending = destination.pending.get(id)
    if (pending === undefined) return false
    destination.pending.delete(id)
    this.#clock.cancel(pending.timer)
    pending.done?.(error)
    return true
  }

  #onResponse(peer: Peer, message: ResponseMessage, text: string): void {
    const pending = peer.pending.get(message.id)
    if (pending === undefined) {
      this.#logger.debug(`dropped a late or unknown reply ${message.id} from ${peer.label}`)
      this.#relay.discard(peer, message.channels)
      return
    }
    this.#settle(peer, message.id, message.error)
    const { from, fromId } = pending
    if (from === undefined || fromId === undefined) {
      this.#relay.discard(peer, message.channels)
      return
    }
    const outbound = this.#readdress(peer, from, text, { id: fromId })
    this.#forward(peer, from, outbound, message.channels, (code, reason) => from.fail(fromId, code, reason))
  }

  #readdress(from: Peer | undefined, destination: Peer, text: string, changes: EnvelopeChanges = {}): string {
    const device = destination.role === 'tool' && from instanceof DevicePeer ? from.session?.key : undefined
    return rewriteEnvelope(text, { ...changes, device, target: undefined })
  }

  #forward(
    from: Peer | undefined,
    destination: Peer,
    text: string,
    channels: readonly string[] | undefined,
    failed: (code: ErrorCode, reason: string) => void,
    priority: 'normal' | 'reserved' = 'normal',
  ): void {
    const dropped = () => failed('Internal', `the ${destination.role} is reading too slowly`)
    const ids = channels ?? []
    if (from === undefined || (ids.length === 0 && !from.chains.has(destination))) {
      if (!destination.sendText(text, priority) && !destination.closed) dropped()
      return
    }
    const inbound = this.#relay.accept(from, ids)
    if (inbound === undefined) {
      failed('InvalidParams', 'the message names a channel that is not open')
      return
    }
    const next = (from.chains.get(destination) ?? Promise.resolve())
      .then(async () => {
        const relayed = inbound.length === 0 ? undefined : await this.#relay.connect(from, inbound, destination)
        const outbound = relayed === undefined ? text : rewriteEnvelope(text, { channels: relayed.ids })
        if (destination.sendText(outbound, priority)) return relayed?.start()
        relayed?.abort()
        if (!destination.closed) dropped()
      })
      .catch((error: unknown) => {
        this.#logger.warn(`could not relay a message from ${from.label}: ${String(error)}`)
        failed('TargetUnavailable', 'the message and its channels could not be relayed')
      })
      .finally(() => {
        if (from.chains.get(destination) === next) from.chains.delete(destination)
      })
    from.chains.set(destination, next)
  }

  #timeoutFor(device: DevicePeer, method: string): number {
    return device.session?.state.isJsDomain(split(method)[0]) === true ? JS_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS
  }

  #refuse(peer: Peer, text: string, errors: string[], validId: number | undefined): void {
    const reason = errors.join('; ')
    this.#logger.warn(`refused a message from ${peer.label}: ${reason}`)
    let value: { id?: unknown; method?: unknown; channels?: unknown } = {}
    try {
      value = JSON.parse(text) ?? {}
    } catch {
      return
    }
    if (Array.isArray(value.channels)) {
      this.#relay.discard(peer, value.channels.filter((id): id is string => typeof id === 'string'))
    }
    const id = validId ?? (Number.isSafeInteger(value.id) ? (value.id as number) : undefined)
    if (id === undefined) return
    if (value.method !== undefined) {
      peer.fail(id, 'InvalidParams', reason)
      return
    }
    const pending = peer.pending.get(id)
    if (!this.#settle(peer, id, { code: 'Internal', message: reason })) return
    if (pending?.from !== undefined && pending.fromId !== undefined) {
      pending.from.fail(pending.fromId, 'Internal', `the ${peer.role} sent an invalid reply: ${reason}`)
    }
  }

  #onDeviceText(device: DevicePeer, text: string): void {
    if (device.session === undefined) {
      this.#onHello(device, text)
      return
    }
    const parsed = parseMessage(text)
    if (!parsed.ok) return this.#refuse(device, text, parsed.errors, parsed.id)
    const { kind, message } = parsed.value
    if (kind === 'response') this.#onResponse(device, message as ResponseMessage, text)
    else if (kind === 'request') this.#onDeviceRequest(device, message as RequestMessage, text)
    else this.#onDeviceEvent(device, message as EventMessage, text)
  }

  #onHello(device: DevicePeer, text: string): void {
    const refuse = (reason: string) => {
      this.#logger.warn(`refused a device: ${reason}`)
      this.#close(device, CLOSE_PROTOCOL_ERROR, 'expected a valid Device.hello')
    }
    if (Buffer.byteLength(text) > MAX_JSON_MESSAGE_BYTES) return refuse('first message is over the size limit')
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      return refuse('first message is not JSON')
    }
    const hello = validateHello(value)
    if (!hello.ok) {
      const mismatch = hello.versionMismatch
      if (mismatch === undefined) return refuse(hello.errors.join('; '))
      this.#logger.warn(
        `refused a device: it speaks protocol ${mismatch.protocol}, link ${mismatch.link}; ` +
          `the hub speaks protocol ${PROTOCOL_VERSION}, link ${LINK_VERSION}`,
      )
      this.#close(device, CLOSE_VERSION_MISMATCH, 'version mismatch')
      return
    }

    const { params } = hello.value
    const { platform, stableId, appId } = params.identity
    const baseKey = deviceKey(platform, stableId, appId)
    const { key, replacedTwin } = this.#assignKey(baseKey, params.processId)
    this.#remember(params.processId, key, replacedTwin ? this.#clock.now() : undefined)
    device.session = { key, baseKey, state: new DeviceState(params) }
    this.#devices.set(key, device)
    this.#logger.info(`${device.label} connected: ${appId} on ${platform}`)

    for (const [domain, subscription] of this.#subscriptions.get(key) ?? []) {
      if (subscription.tools.size > 0) this.#ask(device, `${domain}.enable`)
    }
    this.#announceAdded(device)
  }

  #socketsOf(baseKey: string, processId: string): DevicePeer[] {
    return [...this.#devices.values()].filter(
      (device) => device.session?.baseKey === baseKey && device.session.state.hello.processId === processId,
    )
  }

  #remember(processId: string, key: string, replacedAt?: number): void {
    const entry = { key, replacedAt: replacedAt ?? this.#processes.get(processId)?.replacedAt }
    this.#processes.delete(processId)
    this.#processes.set(processId, entry)
    const max = this.#options.maxRememberedProcesses ?? MAX_REMEMBERED_PROCESSES
    for (const oldest of this.#processes.keys()) {
      if (this.#processes.size <= max) break
      this.#processes.delete(oldest)
    }
  }

  #assignKey(baseKey: string, processId: string): { key: string; replacedTwin: boolean } {
    const siblings = [...this.#devices.values()].filter((device) => device.session?.baseKey === baseKey)
    const known = this.#processes.get(processId)
    const remembered = known?.key

    const sameProcess = this.#socketsOf(baseKey, processId).sort(
      (a, b) => keyRank(a.session!.key) - keyRank(b.session!.key),
    )[0]
    const window = this.#heartbeatIntervalMs * HEARTBEAT_MAX_MISSED_PONGS
    const again = known?.replacedAt !== undefined && this.#clock.now() - known.replacedAt < window

    const idle = siblings.filter((device) => device.missedPongs > 0)
    const stale =
      (sameProcess !== undefined && !again ? sameProcess : undefined) ??
      idle.find((device) => device.session?.key === remembered) ??
      idle[0]
    if (stale !== undefined) {
      const key = stale.session!.key
      this.#logger.info(`${stale.label} is replaced by a new connection`)
      stale.replaced = true
      this.#terminate(stale)
      return { key, replacedTwin: stale === sameProcess }
    }

    let key = baseKey
    if (remembered !== undefined && remembered.split('#')[0] === baseKey && !this.#devices.has(remembered)) {
      key = remembered
    }
    for (let suffix = 2; this.#devices.has(key); suffix++) key = `${baseKey}#${suffix}`
    if (siblings.length > 0) {
      this.#logger.warn(`two live devices report the same identity (processId ${processId}); the new one is ${key}`)
    }
    return { key, replacedTwin: false }
  }

  #onDeviceRequest(device: DevicePeer, message: RequestMessage, text: string): void {
    const [domain] = split(message.method)
    if (domain === 'Hub') {
      this.#relay.discard(device, message.channels)
      if (message.method === 'Hub.time') device.reply(message.id, { now: this.#clock.now() })
      else device.fail(message.id, 'MethodNotFound', `the hub has no ${message.method}`)
      return
    }
    const tool = this.#toolDomains.get(domain)
    if (tool === undefined) {
      this.#relay.discard(device, message.channels)
      device.fail(message.id, 'TargetUnavailable', `no tool serves ${domain}`)
      return
    }
    this.#request(device, tool, message, text, DEVICE_REQUEST_TIMEOUT_MS)
  }

  #onDeviceEvent(device: DevicePeer, message: EventMessage, text: string): void {
    const { key, state } = device.session!
    const [domain] = split(message.method)
    if (message.method === 'Device.hello') {
      this.#logger.warn(`${device.label} sent a second Device.hello; ignored`)
      return
    }
    let recipients: Iterable<ToolPeer>
    if (BROADCAST_DOMAINS.has(domain)) {
      if (!state.apply(message.method, message.params)) {
        this.#logger.warn(`${device.label} sent an unreadable ${message.method}`)
      }
      recipients = this.#tools
    } else {
      recipients = this.#subscriptions.get(key)?.get(domain)?.tools ?? []
    }

    const list = [...recipients]
    const priority = BROADCAST_DOMAINS.has(domain) ? 'reserved' : 'normal'
    if (!message.channels?.length) {
      if (list.length === 0) return
      const outbound = rewriteEnvelope(text, { device: key, target: undefined })
      for (const tool of list) {
        if (device.chains.has(tool)) this.#forward(device, tool, outbound, undefined, () => {}, priority)
        else tool.sendText(outbound, priority)
      }
      return
    }
    if (list.length !== 1) {
      if (list.length > 1) this.#logger.warn(`dropped ${message.method}: it has channels and several recipients`)
      this.#relay.discard(device, message.channels)
      return
    }
    const outbound = rewriteEnvelope(text, { device: key, target: undefined })
    this.#forward(device, list[0]!, outbound, message.channels, () => {}, priority)
  }

  #announceAdded(device: DevicePeer): void {
    const { key, state } = device.session!
    this.#broadcast({ method: 'Hub.deviceAdded', params: state.info(key), device: key })
  }

  #announceRemoved(key: string): void {
    this.#broadcast({ method: 'Hub.deviceRemoved', params: { deviceKey: key }, device: key })
  }

  #broadcast(event: EventMessage): void {
    for (const tool of this.#tools) tool.send(event, 'reserved')
  }

  #onToolText(tool: ToolPeer, text: string): void {
    const parsed = parseMessage(text)
    if (!parsed.ok) return this.#refuse(tool, text, parsed.errors, parsed.id)
    const { kind, message } = parsed.value
    if (kind === 'response') return this.#onResponse(tool, message as ResponseMessage, text)

    const call = message as Omit<RequestMessage, 'id'> & { id?: number }
    const [domain, name] = split(call.method)
    if (domain === 'Hub' && (call.id !== undefined || call.method === 'Hub.hello')) {
      this.#relay.discard(tool, call.channels)
      this.#onHubCall(tool, call)
      return
    }

    const fail = (code: ErrorCode, reason: string) => {
      this.#relay.discard(tool, call.channels)
      if (call.id !== undefined) tool.fail(call.id, code, reason)
      else this.#logger.warn(`dropped ${call.method} from ${tool.label}: ${reason}`)
    }
    if (call.device === undefined) return fail('InvalidParams', `${call.method} needs a device`)
    const device = this.#devices.get(call.device)

    if (name === 'enable') {
      if (device === undefined) return fail('TargetUnavailable', `no device ${call.device}`)
      return this.#enable(tool, device, domain, call, text)
    }
    if (name === 'disable') return this.#disable(tool, call.device, domain, call, text)
    if (device === undefined) return fail('TargetUnavailable', `no device ${call.device}`)

    if (call.id === undefined) {
      this.#forward(tool, device, this.#readdress(tool, device, text), call.channels, () => {})
      return
    }
    this.#request(tool, device, call, text, this.#timeoutFor(device, call.method))
  }

  #onHubCall(tool: ToolPeer, call: { id?: number; method: string; params?: unknown }): void {
    const { id, method } = call
    const params = (call.params ?? {}) as { name?: unknown }
    const answer = (result: unknown) => {
      if (id !== undefined) tool.reply(id, result)
    }
    const fail = (code: ErrorCode, reason: string) => {
      if (id !== undefined) tool.fail(id, code, reason)
    }

    switch (method) {
      case 'Hub.hello':
        if (typeof params.name !== 'string') return fail('InvalidParams', 'params.name must be a string')
        tool.name = params.name
        this.#logger.info(`${tool.label} connected`)
        return answer({})
      case 'Hub.time':
        return answer({ now: this.#clock.now() })
      case 'Hub.listDevices':
        return answer([...this.#devices].map(([key, device]) => device.session!.state.info(key)))
      case 'Hub.registerDomain': {
        const { name } = params
        if (typeof name !== 'string' || !DOMAIN_NAME_PATTERN.test(name)) {
          return fail('InvalidParams', 'params.name must be a domain name')
        }
        if ((RESERVED_DOMAINS as readonly string[]).includes(name)) {
          return fail('InvalidParams', `${name} is a reserved domain`)
        }
        const owner = this.#toolDomains.get(name)
        if (owner !== undefined && owner !== tool) return fail('InvalidParams', `${name} is already registered`)
        this.#toolDomains.set(name, tool)
        tool.domains.add(name)
        return answer({})
      }
      default:
        return fail('MethodNotFound', `the hub has no ${method}`)
    }
  }

  #enable(
    tool: ToolPeer,
    device: DevicePeer,
    domain: string,
    call: Omit<RequestMessage, 'id'> & { id?: number },
    text: string,
  ): void {
    const { key } = device.session!
    let domains = this.#subscriptions.get(key)
    if (domains === undefined) this.#subscriptions.set(key, (domains = new Map()))
    const existing = domains.get(domain)
    if (existing !== undefined) {
      existing.tools.add(tool)
      this.#relay.discard(tool, call.channels)
      if (call.id === undefined) return
      if (existing.waiting !== undefined) existing.waiting.push({ tool, id: call.id })
      else tool.reply(call.id, {})
      return
    }

    const subscription: Subscription = { tools: new Set([tool]), waiting: [] }
    domains.set(domain, subscription)
    this.#request(tool, device, call, text, this.#timeoutFor(device, call.method), (error) => {
      const waiting = subscription.waiting ?? []
      subscription.waiting = undefined
      for (const { tool: other, id } of waiting) {
        if (error === undefined) other.reply(id, {})
        else other.fail(id, error.code, error.message)
      }
      if (error === undefined) return
      subscription.tools.delete(tool)
      for (const { tool: other } of waiting) subscription.tools.delete(other)
      const current = this.#subscriptions.get(device.session!.key)
      if (current?.get(domain) !== subscription || subscription.tools.size > 0) return
      current.delete(domain)
      if (error.code === 'Timeout' && !device.closed) this.#ask(device, `${domain}.disable`)
    })
  }

  #disable(
    tool: ToolPeer,
    key: string,
    domain: string,
    call: Omit<RequestMessage, 'id'> & { id?: number },
    text: string,
  ): void {
    for (let hops = 0; hops < 8 && !this.#subscriptions.has(key) && !this.#devices.has(key); hops++) {
      const moved = this.#movedKeys.get(key)
      if (moved === undefined) break
      key = moved
    }
    const domains = this.#subscriptions.get(key)
    const subscription = domains?.get(domain)
    const wasLast = subscription?.tools.delete(tool) === true && subscription.tools.size === 0
    if (wasLast) domains!.delete(domain)
    const device = this.#devices.get(key)
    if (wasLast && device !== undefined) {
      this.#request(tool, device, call, text, this.#timeoutFor(device, call.method))
      return
    }
    this.#relay.discard(tool, call.channels)
    if (call.id !== undefined) tool.reply(call.id, {})
  }
}

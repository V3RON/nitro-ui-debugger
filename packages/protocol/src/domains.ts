/** Payloads of the built-in domains (§5.3) and the tool protocol (§7.5). */

import type { PLATFORMS } from './constants'
import type { Address, ChannelRef, ResponseMessage } from './messages'

export type Platform = (typeof PLATFORMS)[number]

export type EmptyObject = Record<string, never>

export type DomainInfo = {
  name: string
  version: number
}

// Device

export type DeviceIdentity = {
  platform: Platform
  appId: string
  /** Feeds `deviceKey` (§4.3). */
  stableId: string
  name: string
  model: string
  osVersion: string
  /** Label only. */
  simulatorUdid?: string
  /** Label only. */
  avdName?: string
  /** Label only. */
  pid: number
}

export type HelloParams = {
  protocol: 1
  link: 1
  connectionId: string
  processId: string
  identity: DeviceIdentity
  /** Native domains registered so far. */
  domains: DomainInfo[]
}

export type HelloMessage = {
  method: 'Device.hello'
  params: HelloParams
}

// SPEC-GAP: §5.3 names `Device.state` but not its result. It is diagnostic data, so tools get an open object.
export type DeviceState = Record<string, unknown>

// Target

export type TargetDestroyedParams = {
  target: 'js'
  generation: number
}

/** Marks a new runtime only; its JS domains follow as `Device.domainAdded` (§5.3). */
export type TargetCreatedParams = TargetDestroyedParams

/** `target` and `generation` are set for JS domains and absent for native ones (§5.3). */
export type DomainAddedParams = DomainInfo & {
  target?: 'js'
  generation?: number
}

export type DomainRemovedParams = {
  name: string
}

// Hub

export type HubHelloParams = {
  /** Used in the hub's logs. */
  name: string
}

// SPEC-GAP: §5.3 names `Hub.time` without a result shape; this is milliseconds since the Unix epoch.
export type HubTimeResult = {
  now: number
}

export type HubRegisterDomainParams = {
  name: string
}

// SPEC-GAP: §7.5 lists a `targets` field without its element shape. The hub assembles `domains` from
// `Device.domainAdded` / `domainRemoved` (§5.3).
export type TargetInfo = TargetCreatedParams & {
  domains: DomainInfo[]
}

export type DeviceInfo = {
  /** May carry a `#2`, `#3`… suffix when two live devices share a key (§4.3). */
  deviceKey: string
  name: string
  platform: Platform
  appId: string
  connected: boolean
  /** Labels from `hello` (§4.3); not part of the key. */
  model: string
  osVersion: string
  /** Simulators only: matches `simctl` (§4.3). */
  simulatorUdid?: string
  /** Android emulators only (§4.3). */
  avdName?: string
  domains: DomainInfo[]
  targets: TargetInfo[]
}

// SPEC-GAP: §7.5 doesn't give params for these events. `Hub.deviceAdded` sends a `DeviceInfo`; removal needs only the key.
export type DeviceRemovedParams = {
  deviceKey: string
}

// Log

// SPEC-GAP: §5.3 reserves `Log` without a payload. Levels follow `console.*`; the message is preformatted text.
export type LogLevel = 'trace' | 'debug' | 'log' | 'info' | 'warn' | 'error'

export type LogEntryParams = {
  level: LogLevel
  message: string
  /** Milliseconds since the Unix epoch. */
  timestamp: number
}

// Screenshot

// SPEC-GAP: §5.3 reserves `Screenshot` without a payload. A PNG of the key window, sent over a channel.
export type ScreenshotCaptureResult = {
  image: ChannelRef
  format: 'png'
  /** Pixels. */
  width: number
  /** Pixels. */
  height: number
}

// Method maps

/** Any domain can be enabled and disabled for one device (§5.3). */
export type EnableMethod = `${string}.enable` | `${string}.disable`

export type RequestMap = {
  'Device.state': { params: undefined; result: DeviceState }
  // SPEC-GAP: §7.5 doesn't say whether `Hub.hello` is a request or an event, so both are typed.
  'Hub.hello': { params: HubHelloParams; result: EmptyObject }
  'Hub.time': { params: undefined; result: HubTimeResult }
  'Hub.listDevices': { params: undefined; result: DeviceInfo[] }
  'Hub.registerDomain': { params: HubRegisterDomainParams; result: EmptyObject }
  'Log.enable': { params: undefined; result: EmptyObject }
  'Log.disable': { params: undefined; result: EmptyObject }
  'Screenshot.capture': { params: undefined; result: ScreenshotCaptureResult }
}

export type EventMap = {
  'Device.hello': HelloParams
  'Device.domainAdded': DomainAddedParams
  'Device.domainRemoved': DomainRemovedParams
  'Target.created': TargetCreatedParams
  'Target.destroyed': TargetDestroyedParams
  // SPEC-GAP: §5.3 gives `Hub.broadcast` no params shape.
  'Hub.broadcast': unknown
  'Hub.hello': HubHelloParams
  'Hub.deviceAdded': DeviceInfo
  'Hub.deviceRemoved': DeviceRemovedParams
  'Log.entry': LogEntryParams
}

type WithParams<P> = [P] extends [undefined] ? { params?: undefined } : { params: P }

/** A request of a built-in method, for example `TypedRequest<'Hub.registerDomain'>`. */
export type TypedRequest<M extends keyof RequestMap> = Address & { id: number; method: M; channels?: string[] } & WithParams<
    RequestMap[M]['params']
  >

export type TypedResponse<M extends keyof RequestMap> = Omit<ResponseMessage, 'result'> & {
  result?: RequestMap[M]['result']
}

export type TypedEvent<M extends keyof EventMap> = Address & {
  method: M
  params: EventMap[M]
  channels?: string[]
}

export type EnableRequest = Address & {
  id: number
  method: EnableMethod
}

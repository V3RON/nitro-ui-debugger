import type { PLATFORMS } from './constants'
import type { Address, ChannelRef, ResponseMessage } from './messages'

export type Platform = (typeof PLATFORMS)[number]

export type EmptyObject = Record<string, never>

export type DomainInfo = {
  name: string
  version: number
}

export type DeviceIdentity = {
  platform: Platform
  appId: string
  stableId: string
  name: string
  model: string
  osVersion: string
  simulatorUdid?: string
  avdName?: string
  pid: number
}

export type HelloParams = {
  protocol: 1
  link: 1
  connectionId: string
  processId: string
  identity: DeviceIdentity
  domains: DomainInfo[]
}

export type HelloMessage = {
  method: 'Device.hello'
  params: HelloParams
}

export type DeviceState = Record<string, unknown>

export type TargetDestroyedParams = {
  target: 'js'
  generation: number
}

export type TargetCreatedParams = TargetDestroyedParams

export type DomainAddedParams = DomainInfo & {
  target?: 'js'
  generation?: number
}

export type DomainRemovedParams = {
  name: string
}

export type HubHelloParams = {
  name: string
}

export type HubTimeResult = {
  now: number
}

export type HubRegisterDomainParams = {
  name: string
}

export type TargetInfo = TargetCreatedParams & {
  domains: DomainInfo[]
}

export type DeviceInfo = {
  deviceKey: string
  name: string
  platform: Platform
  appId: string
  connected: boolean
  model: string
  osVersion: string
  simulatorUdid?: string
  avdName?: string
  domains: DomainInfo[]
  targets: TargetInfo[]
}

export type DeviceRemovedParams = {
  deviceKey: string
}

export type LogLevel = 'trace' | 'debug' | 'log' | 'info' | 'warn' | 'error'

export type LogEntryParams = {
  level: LogLevel
  message: string
  timestamp: number
}

export type ScreenshotCaptureResult = {
  image: ChannelRef
  format: 'png'
  width: number
  height: number
}

export type EnableMethod = `${string}.enable` | `${string}.disable`

export type RequestMap = {
  'Device.state': { params: undefined; result: DeviceState }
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
  'Hub.hello': HubHelloParams
  'Hub.deviceAdded': DeviceInfo
  'Hub.deviceRemoved': DeviceRemovedParams
  'Log.entry': LogEntryParams
}

type WithParams<P> = [P] extends [undefined] ? { params?: undefined } : { params: P }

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

// The assertions here are mostly for `tsc`: each message of §5.2, §5.3 and §7.5 has to type-check.
import { expect, test } from 'bun:test'
import type { DeviceInfo, EnableRequest, TypedEvent, TypedRequest, TypedResponse } from '../src'
import { validateHello, validateMessage } from '../src'

const info: DeviceInfo = {
  deviceKey: 'd1b54a611aa30ac1ab21fd9b2e68af6d1a1c5bdc',
  name: 'Debug-A',
  platform: 'ios',
  appId: 'com.example.app',
  connected: true,
  model: 'iPhone18,1',
  osVersion: '26.1',
  simulatorUdid: 'DA0B0D50-EF73-4E02-859B-056FDB05534E',
  domains: [{ name: 'Log', version: 1 }],
  targets: [{ target: 'js', generation: 1, domains: [] }],
}

const hello: TypedEvent<'Device.hello'> = {
  method: 'Device.hello',
  params: {
    protocol: 1,
    link: 1,
    connectionId: 'c',
    processId: 'p',
    identity: { platform: 'ios', appId: 'a', stableId: 's', name: 'n', model: 'm', osVersion: '1', pid: 1 },
    domains: [],
  },
}

const messages = [
  hello,
  { method: 'Device.domainAdded', params: { name: 'Sample', version: 1 } } satisfies TypedEvent<'Device.domainAdded'>,
  { id: 1, method: 'Device.state' } satisfies TypedRequest<'Device.state'>,
  { method: 'Target.created', params: { target: 'js', generation: 1 } } satisfies TypedEvent<'Target.created'>,
  {
    method: 'Device.domainAdded',
    params: { name: 'AppState', version: 1, target: 'js', generation: 2 },
  } satisfies TypedEvent<'Device.domainAdded'>,
  { method: 'Device.domainRemoved', params: { name: 'AppState' } } satisfies TypedEvent<'Device.domainRemoved'>,
  { method: 'Target.destroyed', params: { target: 'js', generation: 1 } } satisfies TypedEvent<'Target.destroyed'>,
  { method: 'Hub.broadcast', params: { n: 1 } } satisfies TypedEvent<'Hub.broadcast'>,
  { id: 1, method: 'Hub.hello', params: { name: 'cli' } } satisfies TypedRequest<'Hub.hello'>,
  { id: 2, method: 'Hub.time' } satisfies TypedRequest<'Hub.time'>,
  { id: 2, result: { now: 0 } } satisfies TypedResponse<'Hub.time'>,
  { id: 3, method: 'Hub.listDevices' } satisfies TypedRequest<'Hub.listDevices'>,
  { id: 3, result: [info] } satisfies TypedResponse<'Hub.listDevices'>,
  { id: 4, method: 'Hub.registerDomain', params: { name: 'Tool' } } satisfies TypedRequest<'Hub.registerDomain'>,
  { method: 'Hub.deviceAdded', device: info.deviceKey, params: info } satisfies TypedEvent<'Hub.deviceAdded'>,
  { method: 'Hub.deviceRemoved', params: { deviceKey: info.deviceKey } } satisfies TypedEvent<'Hub.deviceRemoved'>,
  { id: 5, device: info.deviceKey, method: 'Log.enable' } satisfies TypedRequest<'Log.enable'>,
  { id: 6, device: info.deviceKey, method: 'Log.disable' } satisfies TypedRequest<'Log.disable'>,
  { id: 7, device: info.deviceKey, method: 'Sample.enable' } satisfies EnableRequest,
  { method: 'Log.entry', params: { level: 'warn', message: 'm', timestamp: 0 } } satisfies TypedEvent<'Log.entry'>,
  { id: 8, method: 'Screenshot.capture' } satisfies TypedRequest<'Screenshot.capture'>,
  {
    id: 8,
    result: { image: { channel: 0 }, format: 'png', width: 1, height: 1 },
    channels: ['a9f'],
  } satisfies TypedResponse<'Screenshot.capture'>,
  { id: 9, error: { code: 'TargetUnavailable', message: 'gone' } } satisfies TypedResponse<'Hub.time'>,
]

test('every typed message passes the envelope validator', () => {
  for (const message of messages) expect(validateMessage(message)).toMatchObject({ ok: true })
  expect(validateHello(hello).ok).toBe(true)
})

// @ts-expect-error params are required where the method has them
const missingParams: TypedRequest<'Hub.registerDomain'> = { id: 1, method: 'Hub.registerDomain' }
// @ts-expect-error not one of the error codes
const badCode: TypedResponse<'Hub.time'> = { id: 1, error: { code: 'Nope', message: '' } }
void missingParams
void badCode

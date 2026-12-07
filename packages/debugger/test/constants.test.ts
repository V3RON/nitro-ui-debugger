// The values the device and the hub must agree on, written once in C++ and once in TypeScript.
import { expect, test } from 'bun:test'
import {
  CLOSE_HEARTBEAT_TIMEOUT,
  DEVICE_REQUEST_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_MAX_MISSED_PONGS,
  LINK_VERSION,
  MAX_FRAME_BYTES,
  MAX_JSON_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  RECONNECT_DELAY_MS,
} from 'nitro-ui-debugger-protocol'

const read = (path: string) => Bun.file(`${import.meta.dir}/../${path}`).text()

/** The number `name` is set to, with `'` separators and products worked out. */
function constant(source: string, name: string): number {
  const value = new RegExp(`\\b${name}\\s*(?:=\\s*|\\{)([\\d'* ]+)[;}]`).exec(source)?.[1]
  if (value === undefined) throw new Error(`no constant ${name}`)
  return value.split('*').reduce((product, factor) => product * Number(factor.replaceAll("'", '')), 1)
}

test('cpp/core/Types.hpp matches packages/protocol', async () => {
  const types = await read('cpp/core/Types.hpp')
  const names: [string, number][] = [
    ['kProtocolVersion', PROTOCOL_VERSION],
    ['kLinkVersion', LINK_VERSION],
    ['kMaxMessageBytes', MAX_JSON_MESSAGE_BYTES],
    ['kMaxFrameBytes', MAX_FRAME_BYTES],
    ['kHeartbeatInterval', HEARTBEAT_INTERVAL_MS],
    ['kHeartbeatMaxMissedPongs', HEARTBEAT_MAX_MISSED_PONGS],
    ['kCloseHeartbeatTimeout', CLOSE_HEARTBEAT_TIMEOUT],
    ['kCallTimeout', DEVICE_REQUEST_TIMEOUT_MS],
  ]
  for (const [name, expected] of names) expect([name, constant(types, name)]).toEqual([name, expected])
})

test('both platforms reconnect after the same delay', async () => {
  const ios = await read('cpp/apple/NitroDebuggerSocket.mm')
  const android = await read('android/src/main/java/com/margelo/nitro/app/nitrodebugger/HubSocket.kt')
  expect(Number(/kRetryDelaySeconds = (\d+);/.exec(ios)?.[1]) * 1000).toBe(RECONNECT_DELAY_MS)
  expect(Number(/RETRY_MILLIS = ([\d_]+)L/.exec(android)?.[1]?.replaceAll('_', ''))).toBe(RECONNECT_DELAY_MS)
  // And give each attempt the same time.
  const iosAttempt = Number(/kAttemptSeconds = (\d+);/.exec(ios)?.[1]) * 1000
  expect(Number(/ATTEMPT_MILLIS = ([\d_]+)L/.exec(android)?.[1]?.replaceAll('_', ''))).toBe(iosAttempt)
})

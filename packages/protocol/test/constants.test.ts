import { expect, test } from 'bun:test'
import * as protocol from '../src'

test('the values the spec fixes (§5.1, §5.3, §7.5, §7.6)', () => {
  expect(protocol).toMatchObject({
    PROTOCOL_VERSION: 1,
    LINK_VERSION: 1,
    DEFAULT_HUB_PORT: 9230,
    REQUEST_TIMEOUT_MS: 10_000,
    JS_REQUEST_TIMEOUT_MS: 5_000,
    DEVICE_REQUEST_TIMEOUT_MS: 10_000,
    HEARTBEAT_INTERVAL_MS: 2_000,
    HEARTBEAT_MAX_MISSED_PONGS: 3,
    MAX_JSON_MESSAGE_BYTES: 1_048_576,
    MAX_FRAME_BYTES: 16_777_216,
    CLOSE_MESSAGE_TOO_BIG: 1009,
    CLOSE_VERSION_MISMATCH: 4001,
    CLOSE_HEARTBEAT_TIMEOUT: 4002,
  })
})

test('the main entry point loads no Node built-ins, so the app and browsers can import it', async () => {
  const build = await Bun.build({ entrypoints: [`${import.meta.dir}/../src/index.ts`], target: 'browser' })
  expect(build.success).toBe(true)
  const code = await build.outputs[0]!.text()
  expect(code.includes('createHash')).toBe(false)
})

import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { deviceKey } from '../src/device-key'

/** The §4.3 formula, written out here rather than reused from the implementation. */
function expected(input: string): string {
  return createHash('sha256').update(Buffer.from(input, 'utf8')).digest().subarray(0, 20).toString('hex')
}

describe('deviceKey', () => {
  test('hard-coded vectors, computed with `shasum -a 256`', () => {
    expect(deviceKey('ios', 'DA0B0D50-EF73-4E02-859B-056FDB05534E', 'com.example.spikeapp')).toBe(
      'e16486b7c3323a3f72b3253de7c1bca4d8fec6c7',
    )
    expect(deviceKey('android', '9774d56d682e549c', 'com.example.app')).toBe('d1b54a611aa30ac1ab21fd9b2e68af6d1a1c5bdc')
  })

  test('matches sha256("platform:stableId:appId") cut to 20 bytes', () => {
    expect(deviceKey('ios', 'ABC', 'com.example.app')).toBe(expected('ios:ABC:com.example.app'))
    expect(deviceKey('android', 'żółć-📱', 'com.example.app')).toBe(expected('android:żółć-📱:com.example.app'))
  })

  test('every input changes the key', () => {
    const keys = [
      deviceKey('ios', 'a', 'app'),
      deviceKey('android', 'a', 'app'),
      deviceKey('ios', 'b', 'app'),
      deviceKey('ios', 'a', 'other'),
    ]
    expect(new Set(keys).size).toBe(keys.length)
  })
})

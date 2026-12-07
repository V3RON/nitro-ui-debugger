import { describe, expect, test } from 'bun:test'
import { MAX_JSON_MESSAGE_BYTES } from '../src/constants'
import { parseMessage, validateHello, validateMessage } from '../src/validate'

function errorsOf(result: { ok: boolean; errors?: string[] }): string[] {
  expect(result.ok).toBe(false)
  return result.errors ?? []
}

describe('validateMessage', () => {
  test.each([
    ['request', { id: 1, method: 'Device.state' }],
    ['request', { id: 7, device: 'abc', target: 'js', method: 'Heap.snapshot', params: [1], channels: ['a9f'] }],
    ['response', { id: 1, result: { ok: true }, channels: [] }],
    ['response', { id: 1, error: { code: 'Timeout', message: 'too slow' } }],
    ['response', { id: 1 }],
    ['event', { method: 'Log.entry', params: null, device: 'abc#2' }],
    ['event', { method: 'MMKVStorage.changed.deeply', addedLater: true }],
  ])('accepts a %s: %j', (kind, message) => {
    expect(validateMessage(message)).toEqual({ ok: true, value: { kind, message } as never })
  })

  test.each([
    [null, 'message must be a JSON object'],
    [[{ id: 1 }], 'message must be a JSON object'],
    ['Device.state', 'message must be a JSON object'],
    [{}, 'message needs an id, a method, or both'],
    [{ id: '1', method: 'Device.state' }, 'id must be an integer'],
    [{ id: 1.5 }, 'id must be an integer'],
    [{ id: null, method: 'Device.state' }, 'id must be an integer'],
    [{ method: 'state' }, 'method must have the form "Domain.name"'],
    [{ method: 'Device.' }, 'method must have the form "Domain.name"'],
    [{ method: '.state' }, 'method must have the form "Domain.name"'],
    [{ method: 'device.state' }, 'method must have the form "Domain.name"'],
    [{ method: 5 }, 'method must have the form "Domain.name"'],
    [{ id: 1, params: {} }, 'params is not allowed in a response'],
    [{ id: 1, result: 1, error: { code: 'Internal', message: '' } }, 'a response cannot have both result and error'],
    [{ id: 1, method: 'A.b', result: 1 }, 'result is not allowed in a request'],
    [{ method: 'A.b', error: { code: 'Internal', message: '' } }, 'error is not allowed in an event'],
    [{ id: 1, error: 'boom' }, 'error must be an object'],
    [{ id: 1, error: { code: 'Nope', message: 'x' } }, 'error.code must be one of'],
    [{ id: 1, error: { code: 'Internal' } }, 'error.message must be a string'],
    [{ method: 'A.b', device: 1 }, 'device must be a string'],
    [{ method: 'A.b', target: {} }, 'target must be a string'],
    [{ method: 'A.b', channels: 'a9f' }, 'channels must be an array of channel ids'],
    [{ method: 'A.b', channels: ['has space'] }, 'channels must be an array of channel ids'],
    [{ method: 'A.b', channels: ['x'.repeat(33)] }, 'channels must be an array of channel ids'],
  ])('refuses %j', (message, error) => {
    expect(errorsOf(validateMessage(message)).join('\n')).toContain(error)
  })

  test('keeps the id of a refused message so the caller can answer it', () => {
    expect(validateMessage({ id: 4, method: 'A.b', result: 1 })).toMatchObject({ ok: false, id: 4 })
    expect(validateMessage({ id: 4, error: { code: 'Nope', message: '' } })).toMatchObject({ ok: false, id: 4 })
    expect(validateMessage({ id: 'x', method: 'A.b' })).not.toHaveProperty('id')
  })

  test('treats result: null next to an error as absent', () => {
    const error = { code: 'MethodNotFound', message: 'no such domain' }
    expect(validateMessage({ id: 2, result: null, error })).toEqual({
      ok: true,
      value: { kind: 'response', message: { id: 2, error } as never },
    })
  })

  test('reports every problem at once', () => {
    expect(errorsOf(validateMessage({ id: 'x', method: 'nope', device: 3 }))).toHaveLength(3)
  })
})

describe('parseMessage', () => {
  test('parses a text frame', () => {
    expect(parseMessage('{"id":1,"method":"Hub.time"}')).toEqual({
      ok: true,
      value: { kind: 'request', message: { id: 1, method: 'Hub.time' } },
    })
  })

  test('reports broken JSON instead of throwing', () => {
    expect(errorsOf(parseMessage('{"id":'))[0]).toStartWith('invalid JSON')
    expect(errorsOf(parseMessage(''))[0]).toStartWith('invalid JSON')
  })

  /** A valid event of exactly `bytes` UTF-8 bytes, padded with `filler`. */
  function messageOfSize(bytes: number, filler: string): string {
    const wrap = (padding: string) => JSON.stringify({ method: 'A.b', params: padding })
    const room = bytes - Buffer.from(wrap('')).length
    const width = Buffer.from(filler).length
    const text = wrap(filler.repeat(Math.floor(room / width)) + 'x'.repeat(room % width))
    expect(Buffer.from(text).length).toBe(bytes)
    return text
  }

  test.each(['x', 'é', '€'])('limits a message to 1 MiB of UTF-8, filled with %s', (filler) => {
    expect(parseMessage(messageOfSize(MAX_JSON_MESSAGE_BYTES, filler)).ok).toBe(true)
    expect(errorsOf(parseMessage(messageOfSize(MAX_JSON_MESSAGE_BYTES + 1, filler)))[0]).toContain('larger than')
  })
})

const identity = {
  platform: 'ios',
  appId: 'com.example.app',
  stableId: 'DA0B0D50',
  name: 'Debug-A',
  model: 'iPhone18,1',
  osVersion: '27.2',
  pid: 24752,
}
const params = {
  protocol: 1,
  link: 1,
  connectionId: 'c1',
  processId: 'p1',
  identity,
  domains: [{ name: 'Screenshot', version: 1 }],
}
const hello = (changes: object = {}) => ({ method: 'Device.hello', params: { ...params, ...changes } })

describe('validateHello', () => {
  test('accepts the §5.3 schema, with and without labels', () => {
    const plain = hello({ domains: [] })
    expect(validateHello(plain)).toEqual({ ok: true, value: plain as never })
    const android = hello({ identity: { ...identity, platform: 'android', avdName: 'Pixel_8', simulatorUdid: 'u' } })
    expect(validateHello(android).ok).toBe(true)
  })

  test.each([
    [{ protocol: 2 }, { protocol: 2, link: 1 }],
    [{ link: 3 }, { protocol: 1, link: 3 }],
    // A newer protocol may change the rest of the message.
    [{ protocol: 2, identity: undefined, domains: undefined }, { protocol: 2, link: 1 }],
    // ...including dropping or renaming `link`.
    [{ protocol: 2, link: undefined }, { protocol: 2, link: null }],
  ])('reports a version mismatch for %j', (changes, versionMismatch) => {
    const result = validateHello(hello(changes))
    expect(result).toMatchObject({ ok: false, versionMismatch })
    expect(errorsOf(result)).toHaveLength(1)
  })

  test.each([
    [{ protocol: '1' }, 'params.protocol must be a number'],
    [{ link: undefined }, 'params.link must be a number'],
    [{ domains: [{ name: 'Log', version: 1 }, { name: 'Log', version: 2 }] }, 'params.domains[1].name repeats Log'],
    [{ connectionId: '' }, 'params.connectionId'],
    [{ processId: 12 }, 'params.processId'],
    [{ identity: null }, 'params.identity must be an object'],
    [{ identity: { ...identity, platform: 'web' } }, 'identity.platform'],
    [{ identity: { ...identity, appId: '' } }, 'identity.appId'],
    [{ identity: { ...identity, stableId: '' } }, 'identity.stableId'],
    [{ identity: { ...identity, name: undefined } }, 'identity.name'],
    [{ identity: { ...identity, model: 1 } }, 'identity.model'],
    [{ identity: { ...identity, osVersion: null } }, 'identity.osVersion'],
    [{ identity: { ...identity, simulatorUdid: null } }, 'identity.simulatorUdid'],
    [{ identity: { ...identity, avdName: 8 } }, 'identity.avdName'],
    [{ identity: { ...identity, pid: -1 } }, 'identity.pid'],
    [{ domains: {} }, 'params.domains must be an array'],
    [{ domains: [null] }, 'params.domains[0] must be an object'],
    [{ domains: [{ name: 'bad name', version: 1 }] }, 'params.domains[0].name'],
    [{ domains: [{ name: 'Log' }] }, 'params.domains[0].version'],
  ])('refuses %j', (changes, error) => {
    const result = validateHello(hello(changes))
    expect(errorsOf(result).join('\n')).toContain(error)
    expect(result).not.toHaveProperty('versionMismatch')
  })

  test('refuses things that are not a hello event', () => {
    expect(errorsOf(validateHello(undefined))).toEqual(['message must be a JSON object'])
    expect(errorsOf(validateHello({ method: 'Device.hello' }))).toEqual(['params must be an object'])
    expect(errorsOf(validateHello({ ...hello(), method: 'Device.state' }))).toEqual(['method must be "Device.hello"'])
    expect(errorsOf(validateHello({ ...hello(), id: 1 }))).toEqual(['Device.hello is an event and has no id'])
  })
})

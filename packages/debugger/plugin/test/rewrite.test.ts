// Editing a message's envelope in its own text (§7.4, D-11).
import { describe, expect, it } from 'bun:test'

import { rewriteEnvelope } from '../rewrite'

describe('rewriteEnvelope', () => {
  it('replaces, removes and adds top-level members only', () => {
    const text = '{"id":7,"device":"k","method":"A.b","params":{"id":7,"device":"k","target":"t"},"target":"js"}'
    expect(rewriteEnvelope(text, { id: 12, device: undefined, target: undefined })).toBe(
      '{"id":12,"method":"A.b","params":{"id":7,"device":"k","target":"t"}}',
    )
    expect(rewriteEnvelope('{"method":"A.b"}', { id: 1, device: 'a"b', target: undefined })).toBe(
      '{"method":"A.b","id":1,"device":"a\\"b"}',
    )
  })

  it('keeps formatting around everything it does not edit', () => {
    const text = ' {\n  "id" : 7 ,\n  "result" : [ 1.0, -0, { "a" : "}],\\"\\\\" } ] ,\n  "channels" : [ "x" ]\n} '
    expect(rewriteEnvelope(text, { id: 8 })).toBe(text.replace('7', '8'))
    expect(rewriteEnvelope(text, { channels: ['y', 'z'] })).toBe(text.replace('[ "x" ]', '["y","z"]'))
    expect(rewriteEnvelope(text, { target: undefined })).toBe(text)
  })

  it('reads strings that hold quotes, backslashes and delimiters', () => {
    const params = String.raw`{"a":"\\","b":"\"}","c":"\\\"],{","é":"💥\ud800"}`
    expect(rewriteEnvelope(`{"params":${params},"id":1}`, { id: 2 })).toBe(`{"params":${params},"id":2}`)
  })

  it('finds a key written with escapes, and forwards only the last of a repeated member', () => {
    expect(rewriteEnvelope('{"\\u0069d":1,"method":"A.b"}', { id: 2 })).toBe('{"\\u0069d":2,"method":"A.b"}')
    expect(rewriteEnvelope('{"id":1,"method":"A.b","device":"x","method":"C.d","device":"y"}', { id: 2 })).toBe(
      '{"id":2,"method":"C.d","device":"y"}',
    )
    expect(rewriteEnvelope('{"device":"x","id":1,"device":"y"}', { device: undefined })).toBe('{"id":1}')
  })
})

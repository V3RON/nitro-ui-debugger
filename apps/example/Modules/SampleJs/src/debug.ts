// The `SampleJs` domain: a library with no native code, served through nitro-ui-debugger's JS API.
// Apps load it in development only: `if (__DEV__) require('app-samplejs/debug')`.
import { emit, registerDomain, sendBlob, setEnabledListener, type DomainHandler } from 'nitro-ui-debugger'

let ticks = 0

// A JS handler is synchronous, so this domain has no `later`.
const handle: DomainHandler = (method, params) => {
  if (method === 'SampleJs.ping') return `{"pong":true,"echo":${params}}`
  if (method === 'SampleJs.blob') {
    const bytes = new Uint8Array(256 * 1024)
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
    // The bytes go out with this reply; the JSON refers to them by the index.
    const channel = sendBlob(bytes.buffer)
    return JSON.stringify({ data: { channel }, byteLength: bytes.length })
  }
  throw new Error(`MethodNotFound: no method ${method}`)
}

// A hot update can run this module again in the same JS runtime, where a second `registerDomain` throws.
const runtime = globalThis as { sampleJsHandler?: DomainHandler; sampleJsTimer?: ReturnType<typeof setInterval> }
if (runtime.sampleJsHandler === undefined) {
  registerDomain('SampleJs', (method, params) => runtime.sampleJsHandler!(method, params))
}
runtime.sampleJsHandler = handle

// Runs when the first tool enables `SampleJs`, and when the last one disables it.
setEnabledListener('SampleJs', (enabled) => {
  clearInterval(runtime.sampleJsTimer)
  runtime.sampleJsTimer = enabled ? setInterval(() => emit('SampleJs', 'tick', `{"seq":${++ticks}}`), 1000) : undefined
})

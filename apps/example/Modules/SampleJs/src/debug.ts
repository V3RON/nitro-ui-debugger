import { emit, registerDomain, sendBlob, setEnabledListener, type DomainHandler } from 'nitro-ui-debugger'

let ticks = 0

const handle: DomainHandler = (method, params) => {
  if (method === 'SampleJs.ping') return `{"pong":true,"echo":${params}}`
  if (method === 'SampleJs.blob') {
    const bytes = new Uint8Array(256 * 1024)
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
    const channel = sendBlob(bytes.buffer)
    return JSON.stringify({ data: { channel }, byteLength: bytes.length })
  }
  throw new Error(`MethodNotFound: no method ${method}`)
}

const runtime = globalThis as { sampleJsHandler?: DomainHandler; sampleJsTimer?: ReturnType<typeof setInterval> }
if (runtime.sampleJsHandler === undefined) {
  registerDomain('SampleJs', (method, params) => runtime.sampleJsHandler!(method, params))
}
runtime.sampleJsHandler = handle

setEnabledListener('SampleJs', (enabled) => {
  clearInterval(runtime.sampleJsTimer)
  runtime.sampleJsTimer = enabled ? setInterval(() => emit('SampleJs', 'tick', `{"seq":${++ticks}}`), 1000) : undefined
})

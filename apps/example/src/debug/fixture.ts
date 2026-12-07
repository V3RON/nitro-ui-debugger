// The example app's own debugger domain, `DeviceCheck`: what an app registers from JS. The device check
// (`packages/debugger/test/device`) and `scripts/e2e.ts` drive it. Development only: see `index.tsx`.
import { emit, getDebugSession, registerDomain, sendBlob, setEnabledListener } from 'nitro-ui-debugger'
import { checksum, pattern } from './pattern'

let enabled = false
/** The `tag` of every echo this runtime served, so a tool can tell which requests reached it. */
const tags: string[] = []

registerDomain('DeviceCheck', (method, params) => {
  const args = (JSON.parse(params) ?? {}) as { size?: number; tag?: string }
  if (method === 'DeviceCheck.echo') {
    if (typeof args.tag === 'string') tags.push(args.tag)
    return JSON.stringify({ echo: args, generation: getDebugSession().generation, enabled })
  }
  if (method === 'DeviceCheck.tags') {
    return JSON.stringify({ tags })
  }
  if (method === 'DeviceCheck.blob') {
    const bytes = pattern(args.size ?? 256 * 1024)
    // A blob goes out with this reply; the JSON refers to it by the index `sendBlob` returns.
    const index = sendBlob(bytes.buffer as ArrayBuffer)
    return JSON.stringify({ body: { channel: index }, size: bytes.length, checksum: checksum(bytes) })
  }
  throw new Error(`MethodNotFound: no method ${method}`)
})

setEnabledListener('DeviceCheck', (value) => {
  enabled = value
  emit('DeviceCheck', 'enabledChanged', JSON.stringify({ enabled, generation: getDebugSession().generation }))
})

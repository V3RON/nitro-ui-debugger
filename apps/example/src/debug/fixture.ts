import { emit, getDebugSession, registerDomain, sendBlob, setEnabledListener } from 'nitro-ui-debugger'
import { checksum, pattern } from './pattern'

let enabled = false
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
    const index = sendBlob(bytes.buffer as ArrayBuffer)
    return JSON.stringify({ body: { channel: index }, size: bytes.length, checksum: checksum(bytes) })
  }
  throw new Error(`MethodNotFound: no method ${method}`)
})

setEnabledListener('DeviceCheck', (value) => {
  enabled = value
  emit('DeviceCheck', 'enabledChanged', JSON.stringify({ enabled, generation: getDebugSession().generation }))
})

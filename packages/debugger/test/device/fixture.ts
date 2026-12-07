// The app side of the device check: a JS domain `DeviceCheck`. Import it from the app's entry for the
// run only (see README.md); it is not part of the package.
import { emit, getDebugSession, registerDomain, sendBlob, setEnabledListener } from '../../src/index'
import { checksum, pattern } from './pattern'

let enabled = false

registerDomain('DeviceCheck', (method, params) => {
  const args = (JSON.parse(params) ?? {}) as { size?: number }
  if (method === 'DeviceCheck.echo') {
    return JSON.stringify({ echo: args, generation: getDebugSession().generation, enabled })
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

// Prints every device connected to the hub and the domains it serves.
//
//   bun docs/examples/tool/list-devices.ts [ws://127.0.0.1:9230/tool]
import type { DeviceInfo } from 'nitro-ui-debugger-protocol'

import { connectTool } from './client'

const tool = await connectTool(process.argv[2])
const { result } = await tool.request('Hub.listDevices')

const devices = result as DeviceInfo[]
if (devices.length === 0) console.log('no devices')
for (const device of devices) {
  const label = device.simulatorUdid ?? device.avdName ?? device.model
  console.log(`${device.deviceKey}  ${device.name} (${device.platform}, ${label})  ${device.appId}`)
  console.log(`  ${device.domains.map((domain) => domain.name).join(', ') || 'no domains'}`)
}

await tool.close()
process.exit(0)

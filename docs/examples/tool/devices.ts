import type {
  DeviceInfo,
  DeviceRemovedParams,
  DomainAddedParams,
  DomainRemovedParams,
  EventMessage,
} from 'nitro-ui-debugger-protocol'

import type { Tool } from './client'

export type Device = {
  info: DeviceInfo
  domains: Set<string>
}

export async function watchDevices(tool: Tool, changed: () => void = () => {}) {
  const devices = new Map<string, Device>()
  const add = (info: DeviceInfo) =>
    devices.set(info.deviceKey, { info, domains: new Set(info.domains.map((domain) => domain.name)) })

  function apply({ method, params, device: key }: EventMessage): void {
    if (method === 'Hub.deviceAdded') add(params as DeviceInfo)
    else if (method === 'Hub.deviceRemoved') devices.delete((params as DeviceRemovedParams).deviceKey)
    else if (method === 'Device.domainAdded') devices.get(key!)?.domains.add((params as DomainAddedParams).name)
    else if (method === 'Device.domainRemoved') devices.get(key!)?.domains.delete((params as DomainRemovedParams).name)
    else return
    changed()
  }

  tool.onEvent(apply)
  const { result } = await tool.request('Hub.listDevices')
  devices.clear()
  for (const info of result as DeviceInfo[]) add(info)
  return devices
}

export async function findDevice(tool: Tool, domain: string, timeoutMs = 30_000): Promise<string> {
  let check = () => {}
  const devices = await watchDevices(tool, () => check())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no device serves ${domain}`)), timeoutMs)
    check = () => {
      for (const [key, device] of devices) {
        if (!device.domains.has(domain)) continue
        clearTimeout(timer)
        resolve(key)
        return
      }
    }
    check()
  })
}

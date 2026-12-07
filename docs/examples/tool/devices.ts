// Keeps a live list of devices and their domains.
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
    // Track domains by name. After a reload, the new runtime's `domainAdded` can arrive before the
    // old runtime's `Target.destroyed`, so don't clear domains when a `Target.*` event arrives.
    else if (method === 'Device.domainAdded') devices.get(key!)?.domains.add((params as DomainAddedParams).name)
    else if (method === 'Device.domainRemoved') devices.get(key!)?.domains.delete((params as DomainRemovedParams).name)
    else return
    changed()
  }

  // Listen first. The list covers every event sent before its reply, so replacing the map is safe.
  tool.onEvent(apply)
  const { result } = await tool.request('Hub.listDevices')
  devices.clear()
  for (const info of result as DeviceInfo[]) add(info)
  return devices
}

/** The first device that serves `domain`, waiting for one to turn up. */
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

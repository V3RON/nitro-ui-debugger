// Which device a command talks to, and how devices are printed.
import type { DeviceInfo } from 'nitro-ui-debugger-protocol'

import { CliError, EXIT } from './errors'

/** What `devices --json` prints for one device. */
export function summary(device: DeviceInfo) {
  const { deviceKey, name, platform, appId, model, osVersion, simulatorUdid, avdName, domains } = device
  // `JSON.stringify` drops the labels a device doesn't have.
  return { deviceKey, name, platform, appId, model, osVersion, simulatorUdid, avdName, domains: sorted(domains) }
}

export const sorted = (domains: DeviceInfo['domains']) => [...domains].sort((a, b) => a.name.localeCompare(b.name))

/** Names come from apps: keep their control characters away from the terminal. */
export const printable = (text: string) => text.replace(/\p{Cc}/gu, '?')

const label = (device: DeviceInfo) =>
  device.simulatorUdid ? `simulator ${device.simulatorUdid}` : device.avdName ? `avd ${device.avdName}` : undefined

const line = (device: DeviceInfo) =>
  printable(
    `  ${device.deviceKey}  ${device.name} (${[device.platform, label(device)].filter(Boolean).join(', ')})  ${device.appId}`,
  )

export function describeDevices(devices: DeviceInfo[]): string {
  if (devices.length === 0) return 'no devices connected'
  return devices
    .map((device) =>
      [
        `${device.deviceKey}  ${device.name}`,
        `  ${device.platform} ${device.osVersion}, ${device.model}, ${device.appId}`,
        ...(label(device) ? [`  ${label(device)}`] : []),
        `  domains: ${sorted(device.domains).map((domain) => domain.name).join(', ') || 'none'}`,
      ]
        .map(printable)
        .join('\n'),
    )
    .join('\n')
}

export function describeDomains(devices: DeviceInfo[]): string {
  if (devices.length === 0) return 'no devices connected'
  return devices
    .map((device) =>
      [
        `${device.deviceKey}  ${device.name}`,
        ...(device.domains.length ? sorted(device.domains).map((d) => `  ${d.name} ${d.version}`) : ['  no domains']),
      ]
        .map(printable)
        .join('\n'),
    )
    .join('\n')
}

/**
 * The device `wanted` names: its key, simulator UDID or AVD name, or else the start of its key. Without
 * `wanted`, the only device there is.
 */
export function pickDevice(devices: DeviceInfo[], wanted: string | undefined): DeviceInfo {
  const fail = (message: string, among: DeviceInfo[]) => {
    throw new CliError(EXIT.device, [message, ...among.map(line)].join('\n'))
  }
  if (devices.length === 0) return fail('no devices connected', [])
  if (wanted === undefined) {
    if (devices.length === 1) return devices[0]!
    return fail(`${devices.length} devices are connected; pick one with --device:`, devices)
  }
  const udid = wanted.toLowerCase()
  const tests: ((device: DeviceInfo) => boolean)[] = [
    // A whole key wins over the start of one: `<key>#2` also starts with `<key>`.
    (device) => device.deviceKey === wanted,
    (device) => device.simulatorUdid?.toLowerCase() === udid || device.avdName === wanted,
    (device) => device.deviceKey.startsWith(wanted),
  ]
  for (const test of tests) {
    const found = devices.filter(test)
    if (found.length === 1) return found[0]!
    if (found.length > 1) return fail(`--device ${wanted} matches ${found.length} devices:`, found)
  }
  return fail(`no device matches --device ${wanted}; connected:`, devices)
}

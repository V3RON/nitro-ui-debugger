/** Advertises the hub for physical devices, with `dns-sd` as the dev server does. */

import type { Logger } from 'nitro-ui-debugger-link'

// The type physical devices are meant to browse; no device browses it in v1. It sits next to the dev server's `_nitroui._tcp`.
export const SERVICE_TYPE = '_nitroui-debug._tcp'

export type Advertiser = (name: string, port: number) => { stop(): void }

export function dnsSdAdvertiser(logger: Logger, command = 'dns-sd', platform: string = process.platform): Advertiser {
  return (name, port) => {
    if (platform !== 'darwin') return { stop() {} }
    try {
      const child = Bun.spawn([command, '-R', name, SERVICE_TYPE, 'local.', String(port)], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      })
      child.unref()
      const kill = () => child.kill()
      process.on('exit', kill)
      return {
        stop() {
          process.off('exit', kill)
          kill()
        },
      }
    } catch (error) {
      logger.warn(`cannot advertise the hub over Bonjour: ${String(error)}`)
      return { stop() {} }
    }
  }
}

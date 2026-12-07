import { createHash } from 'node:crypto'
import type { Platform } from './domains'

export function deviceKey(platform: Platform, stableId: string, appId: string): string {
  return createHash('sha256').update(`${platform}:${stableId}:${appId}`, 'utf8').digest('hex').slice(0, 40)
}

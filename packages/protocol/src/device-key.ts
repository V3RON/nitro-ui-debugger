/**
 * A separate entry point because it needs `node:crypto`: the rest of the package also loads in the
 * app's JS runtime and in browsers. Only the hub computes keys (§4.3).
 */

import { createHash } from 'node:crypto'
import type { Platform } from './domains'

/** The first 20 bytes, in hex, of `sha256(platform + ":" + stableId + ":" + appId)` (§4.3). */
export function deviceKey(platform: Platform, stableId: string, appId: string): string {
  return createHash('sha256').update(`${platform}:${stableId}:${appId}`, 'utf8').digest('hex').slice(0, 40)
}

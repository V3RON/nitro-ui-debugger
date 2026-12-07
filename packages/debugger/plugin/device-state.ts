/** What the hub knows about one connected device's domains and runtimes (§5.3). */

import { DOMAIN_NAME_PATTERN } from 'nitro-ui-debugger-protocol'
import type { DeviceInfo, DomainInfo, HelloParams } from 'nitro-ui-debugger-protocol'

type Domain = {
  version: number
  /** Set when a JS runtime owns the domain. */
  generation?: number
}

const isGeneration = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export class DeviceState {
  readonly #domains = new Map<string, Domain>()
  readonly #generations = new Set<number>()

  constructor(readonly hello: HelloParams) {
    for (const { name, version } of hello.domains) this.#domains.set(name, { version })
  }

  isJsDomain(name: string): boolean {
    return this.#domains.get(name)?.generation !== undefined
  }

  /** Applies a `Device.*` or `Target.*` event. False if it announces something unreadable. */
  apply(method: string, params: unknown): boolean {
    if (!['Device.domainAdded', 'Device.domainRemoved', 'Target.created', 'Target.destroyed'].includes(method)) {
      return true
    }
    if (typeof params !== 'object' || params === null) return false
    const { name, version, target, generation } = params as Record<string, unknown>

    if (method === 'Target.created' || method === 'Target.destroyed') {
      if (!isGeneration(generation)) return false
      if (method === 'Target.created') {
        this.#generations.add(generation)
        return true
      }
      this.#generations.delete(generation)
      for (const [domain, owner] of this.#domains) {
        if (owner.generation === generation) this.#domains.delete(domain)
      }
      return true
    }

    if (typeof name !== 'string' || !DOMAIN_NAME_PATTERN.test(name)) return false
    if (method === 'Device.domainRemoved') {
      this.#domains.delete(name)
      return true
    }
    if (!Number.isSafeInteger(version)) return false
    if (target === undefined) {
      this.#domains.set(name, { version: version as number })
      return true
    }
    if (target !== 'js' || !isGeneration(generation)) return false
    // A known name with a new owner is a move.
    this.#domains.set(name, { version: version as number, generation })
    return true
  }

  info(deviceKey: string): DeviceInfo {
    const domains: DomainInfo[] = []
    // A JS domain names its runtime even if no `Target.created` did.
    const targets = new Map<number, DomainInfo[]>([...this.#generations].map((generation) => [generation, []]))
    for (const [name, { version, generation }] of this.#domains) {
      domains.push({ name, version })
      if (generation === undefined) continue
      const list = targets.get(generation) ?? []
      list.push({ name, version })
      targets.set(generation, list)
    }
    const { identity } = this.hello
    return {
      deviceKey,
      name: identity.name,
      platform: identity.platform,
      appId: identity.appId,
      // SPEC-GAP: §7.5 lists a `connected` field. The hub forgets a device when its socket closes, so it is
      // always true.
      connected: true,
      model: identity.model,
      osVersion: identity.osVersion,
      ...(identity.simulatorUdid === undefined ? {} : { simulatorUdid: identity.simulatorUdid }),
      ...(identity.avdName === undefined ? {} : { avdName: identity.avdName }),
      domains,
      targets: [...targets]
        .sort(([a], [b]) => a - b)
        .map(([generation, list]) => ({ target: 'js', generation, domains: list })),
    }
  }
}

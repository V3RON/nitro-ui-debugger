import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/NitroDebugger'

@iOS({ language: 'swift', implementation: { className: 'HybridNitroDebugger' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridNitroDebugger' } })
export declare class NitroDebugger extends HybridObject {
  public constructor()
  getMessage(): string
}

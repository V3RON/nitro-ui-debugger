import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/ThirdPartySample'

@iOS({ language: 'swift', implementation: { className: 'HybridThirdPartySample' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridThirdPartySample' } })
export declare class ThirdPartySample extends HybridObject {
  public constructor()
  getMessage(): string
}

import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/SpikeHard'

@iOS({ language: 'swift', implementation: { className: 'HybridSpikeHard' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridSpikeHard' } })
export declare class SpikeHard extends HybridObject {
  public constructor()
  getMessage(): string
}

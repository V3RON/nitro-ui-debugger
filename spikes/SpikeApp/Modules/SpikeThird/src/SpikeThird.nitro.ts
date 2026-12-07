import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/SpikeThird'

@iOS({ language: 'swift', implementation: { className: 'HybridSpikeThird' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridSpikeThird' } })
export declare class SpikeThird extends HybridObject {
  public constructor()
  getMessage(): string
}

import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/SampleSwiftKotlin'

/** A library with Swift and Kotlin code. Creating it also registers its debugger domain. */
@iOS({ language: 'swift', implementation: { className: 'HybridSampleSwiftKotlin' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridSampleSwiftKotlin' } })
export declare class SampleSwiftKotlin extends HybridObject {
  public constructor()
  getMessage(): string
}

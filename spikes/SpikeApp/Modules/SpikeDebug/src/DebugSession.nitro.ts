import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/DebugSession'

/** One per JS runtime. Its native destructor is how the debugger learns the runtime is gone. */
@iOS({ language: 'c++', implementation: { className: 'HybridDebugSession', include: '<SpikeDebug/HybridDebugSession.hpp>' } })
@Android({ language: 'c++', implementation: { className: 'HybridDebugSession', include: '<SpikeDebug/HybridDebugSession.hpp>' } })
export declare class DebugSession extends HybridObject {
  public constructor()
  /** Which runtime this is: 1 for the first, 2 after the first reload, and so on. */
  readonly generation: number
  /** Serves `<name>.*` requests from tools with a JS function (JSON in, JSON out). */
  registerDomain(name: string, handler: (method: string, params: string) => string): void
  /** Native code copies the bytes and sends them as one binary frame. */
  sendBlob(data: ArrayBuffer): void
  /** Native state as JSON. */
  static state(): string
  /** Saves the hub URL and connects natively (no-op if already connected to it). */
  static connect(url: string): void
}

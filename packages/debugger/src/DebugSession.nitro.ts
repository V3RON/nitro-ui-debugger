import { Android, iOS, type CustomType, type HybridObject } from 'nitro-core'

export * from '#nitro/DebugSession'

/**
 * Serves a JS domain: the full `Domain.method` and the params as JSON in, the result as JSON out.
 * Synchronous in v1. Throw to answer an error; a message starting with an error code and a colon
 * (`InvalidParams: …`) picks that code.
 */
export type DomainHandler = (method: string, params: string) => string

/**
 * A `DomainHandler` as native code receives it: with its runtime's dispatcher, so native code makes the
 * call itself (`sendBlob` needs that). Nitrogen takes a custom type only without a call signature, hence
 * `Function`; `registerDomain` of the exported `DebugSession` (session.ts) takes the real signature.
 */
export type NativeDomainHandler = CustomType<
  Function,
  'JsDomainHandler',
  { include: 'session/JsDomainHandler.hpp' }
>

/**
 * One JS runtime's side of the debugger. Its native destructor is how the debugger learns the runtime
 * ended, so keep one per runtime (`getDebugSession()`). In Release builds every method does nothing.
 */
@iOS({ language: 'c++', implementation: { className: 'HybridDebugSession', include: '"session/HybridDebugSession.hpp"' } })
@Android({
  language: 'c++',
  implementation: { className: 'HybridDebugSession', include: '"session/HybridDebugSession.hpp"' },
})
export declare class DebugSession extends HybridObject {
  public constructor()
  /** Which runtime this is: 1 for the first, 2 after the first reload, and so on. 0 in Release. */
  readonly generation: number
  /**
   * Serves `<name>.*` requests. Throws if the name is invalid, reserved or taken, which includes a second
   * registration by this runtime.
   */
  registerDomain(name: string, handler: NativeDomainHandler): void
  /**
   * Sends the event `<domain>.<event>` with `json` as its params. Best effort: dropped while disconnected or
   * over 1 MiB. Throws for params that are not JSON, an invalid or built-in (`Device`, `Target`, `Hub`)
   * domain name or an empty event name.
   */
  emit(domain: string, event: string, json: string): void
  /**
   * Only while one of this session's domain handlers runs: copies the bytes onto a binary channel of its
   * reply and returns the channel's index, to write as `{ "channel": <index> }` in the result.
   * Throws anywhere else. Returns -1 in Release.
   */
  sendBlob(data: ArrayBuffer): number
  /** Told when tools enable or disable `domain`; told at once if it is enabled already. One per domain. */
  setEnabledListener(domain: string, listener: (enabled: boolean) => void): void
  /** Connects the native socket to a hub (no-op if already connected to it). */
  static connect(url: string): void
  /**
   * The native `Device.state` as JSON; `null` in Release or if native code is too busy to answer. It blocks
   * the calling JS thread, which in NitroUI is the main thread, for up to 1 s: keep it out of UI code.
   */
  static state(): string
}

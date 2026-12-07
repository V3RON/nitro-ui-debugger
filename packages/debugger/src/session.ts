// The runtime's one DebugSession, shared by the agent and the facade.
import { DebugSession as NativeDebugSession, type DomainHandler } from './DebugSession.nitro'

/** The native session of this JS runtime (see `DebugSession.nitro.ts` for each member). */
export type DebugSession = Omit<NativeDebugSession, 'registerDomain'> & {
  registerDomain(name: string, handler: DomainHandler): void
}

// A global, so that two copies of this module in one runtime still share one session.
const key = '__nitroUIDebuggerSession'

/** The one `DebugSession` of this JS runtime, created on first use and kept alive on `globalThis`. */
export function getDebugSession(): DebugSession {
  const holder = globalThis as { [key]?: DebugSession }
  // A second session would look like a second runtime to tools.
  return (holder[key] ??= new NativeDebugSession())
}

/** Serves `<name>.*` requests from tools with a synchronous function: JSON in, JSON out. */
export function registerDomain(name: string, handler: DomainHandler): void {
  getDebugSession().registerDomain(name, handler)
}

/** Sends the event `<domain>.<event>` to tools, with `json` as its params. */
export function emit(domain: string, event: string, json: string): void {
  getDebugSession().emit(domain, event, json)
}

/** Inside a domain handler only: attaches the bytes to its reply and returns their channel index. */
export function sendBlob(data: ArrayBuffer): number {
  return getDebugSession().sendBlob(data)
}

/** Calls `listener` when tools enable or disable the events of `domain`. */
export function setEnabledListener(domain: string, listener: (enabled: boolean) => void): void {
  getDebugSession().setEnabledListener(domain, listener)
}

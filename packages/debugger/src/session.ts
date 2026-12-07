import { DebugSession as NativeDebugSession, type DomainHandler, type NativeDomainHandler } from './DebugSession.nitro'

/** The debugger session of this JS runtime. */
export type DebugSession = Pick<NativeDebugSession, 'generation' | 'emit' | 'sendBlob' | 'setEnabledListener'> & {
  registerDomain(name: string, handler: DomainHandler): void
}

const key = '__nitroUIDebuggerSession'

function createSession(): DebugSession {
  const native = new NativeDebugSession()
  return {
    get generation() {
      return native.generation
    },
    registerDomain: (name, handler) => native.registerDomain(name, handler as unknown as NativeDomainHandler),
    emit: (domain, event, json) => native.emit(domain, event, json),
    sendBlob: (data) => native.sendBlob(data),
    setEnabledListener: (domain, listener) => native.setEnabledListener(domain, listener),
  }
}

/** The one `DebugSession` of this JS runtime, created on first use and kept alive on `globalThis`. */
export function getDebugSession(): DebugSession {
  const holder = globalThis as { [key]?: DebugSession }
  return (holder[key] ??= createSession())
}

/**
 * Serves `<name>.*` requests from tools with a synchronous function: JSON in, JSON out. Register a name
 * once per runtime: a second call throws, also when hot reload evaluates your module again.
 */
export function registerDomain(name: string, handler: DomainHandler): void {
  getDebugSession().registerDomain(name, handler)
}

/**
 * Sends the event `<domain>.<event>` to tools, with `json` as its params. Dropped while disconnected;
 * throws for params that are not JSON or a name the debugger cannot send.
 */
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

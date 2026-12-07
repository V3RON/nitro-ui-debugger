// `nitro-ui-debugger`: what app and third-party JS can use (SPEC §6.4).

/** A JS domain's handler: `Domain.method` and the params as JSON in, the result as JSON out. */
export type { DomainHandler } from './DebugSession.nitro'
/** The session type, and helpers for its methods; each is documented in `session.ts`. */
export { emit, getDebugSession, registerDomain, sendBlob, setEnabledListener, type DebugSession } from './session'

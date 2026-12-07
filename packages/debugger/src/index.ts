/** A JS domain's handler: `Domain.method` and the params as JSON in, the result as JSON out. */
export type { DomainHandler } from './DebugSession.nitro'
export { emit, getDebugSession, registerDomain, sendBlob, setEnabledListener, type DebugSession } from './session'

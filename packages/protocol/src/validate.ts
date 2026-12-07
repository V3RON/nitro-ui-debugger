/** Runtime validators. Bad input is reported in `errors`, never thrown. */

import {
  CHANNEL_ID_PATTERN,
  DOMAIN_NAME_PATTERN,
  ERROR_CODES,
  LINK_VERSION,
  MAX_JSON_MESSAGE_BYTES,
  PLATFORMS,
  PROTOCOL_VERSION,
} from './constants'
import type { HelloMessage } from './domains'
import type { EventMessage, RequestMessage, ResponseMessage } from './messages'

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: string[] }

/** A failed envelope check carries the message's `id` when it had a usable one, so the caller can reply or fail the pending request (§5.2, §7.5). */
export type MessageValidation = { ok: true; value: ClassifiedMessage } | { ok: false; errors: string[]; id?: number }

export type ClassifiedMessage =
  | { kind: 'request'; message: RequestMessage }
  | { kind: 'response'; message: ResponseMessage }
  | { kind: 'event'; message: EventMessage }

export type HelloValidation =
  | { ok: true; value: HelloMessage }
  | {
      ok: false
      errors: string[]
      /** Set when the versions differ: close with `CLOSE_VERSION_MISMATCH` and log these (§5.3). */
      versionMismatch?: { protocol: number; link: number | null }
    }

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `Domain.name`, with a valid domain name before the first dot. */
function isMethodName(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const dot = value.indexOf('.')
  return dot > 0 && dot < value.length - 1 && DOMAIN_NAME_PATTERN.test(value.slice(0, dot))
}

/**
 * Checks the envelope of an already parsed message (§5.2) and says which kind it is.
 * `params` and `result` stay unchecked: only their handler decodes them. Unknown fields are allowed.
 */
export function validateMessage(value: unknown): MessageValidation {
  if (!isObject(value)) return { ok: false, errors: ['message must be a JSON object'] }

  const errors: string[] = []
  const hasId = value.id !== undefined
  const hasMethod = value.method !== undefined
  // SPEC-GAP: §5.2 says `id: number`. Fractions and unsafe integers are refused: they may not echo back exactly.
  if (!hasId && !hasMethod) errors.push('message needs an id, a method, or both')
  if (hasId && !Number.isSafeInteger(value.id)) errors.push('id must be an integer')
  if (hasMethod && !isMethodName(value.method)) errors.push('method must have the form "Domain.name"')

  const kind = !hasMethod ? 'response' : hasId ? 'request' : 'event'
  // SPEC-GAP: §5.2 lists the fields of each kind but not what to do with another kind's. They are refused.
  if (kind === 'response') {
    if (value.params !== undefined) errors.push('params is not allowed in a response')
    // `result: null` next to an error counts as absent: some JSON builders always write `result`.
    if (value.result !== undefined && value.result !== null && value.error !== undefined) {
      errors.push('a response cannot have both result and error')
    }
  } else {
    const article = kind === 'event' ? 'an' : 'a'
    if (value.result !== undefined) errors.push(`result is not allowed in ${article} ${kind}`)
    if (value.error !== undefined) errors.push(`error is not allowed in ${article} ${kind}`)
  }

  if (value.error !== undefined) {
    const error = value.error
    if (!isObject(error)) {
      errors.push('error must be an object')
    } else {
      if (!(ERROR_CODES as readonly unknown[]).includes(error.code)) {
        errors.push(`error.code must be one of ${ERROR_CODES.join(', ')}`)
      }
      if (typeof error.message !== 'string') errors.push('error.message must be a string')
    }
  }

  for (const key of ['device', 'target'] as const) {
    if (value[key] !== undefined && typeof value[key] !== 'string') errors.push(`${key} must be a string`)
  }

  const channels = value.channels
  if (channels !== undefined) {
    const valid = Array.isArray(channels) && channels.every((id) => typeof id === 'string' && CHANNEL_ID_PATTERN.test(id))
    if (!valid) errors.push('channels must be an array of channel ids')
  }

  if (errors.length > 0) {
    return Number.isSafeInteger(value.id) ? { ok: false, errors, id: value.id as number } : { ok: false, errors }
  }
  if (kind === 'response' && value.result === null && value.error !== undefined) {
    const { result: _ignored, ...rest } = value
    return { ok: true, value: { kind, message: rest } as ClassifiedMessage }
  }
  return { ok: true, value: { kind, message: value } as ClassifiedMessage }
}

function exceedsJsonLimit(text: string): boolean {
  // A UTF-16 code unit is 1 to 3 UTF-8 bytes, so most texts need no encoding.
  if (text.length > MAX_JSON_MESSAGE_BYTES) return true
  if (text.length * 3 <= MAX_JSON_MESSAGE_BYTES) return false
  return new TextEncoder().encode(text).length > MAX_JSON_MESSAGE_BYTES
}

/** Parses one text frame: size limit (§5.1), JSON, then {@link validateMessage}. */
export function parseMessage(text: string): MessageValidation {
  if (exceedsJsonLimit(text)) {
    return { ok: false, errors: [`message is larger than ${MAX_JSON_MESSAGE_BYTES} bytes`] }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    return { ok: false, errors: [`invalid JSON: ${error instanceof Error ? error.message : String(error)}`] }
  }
  return validateMessage(value)
}

/** Checks a parsed `Device.hello` message (§5.3). */
export function validateHello(value: unknown): HelloValidation {
  if (!isObject(value)) return { ok: false, errors: ['message must be a JSON object'] }

  const errors: string[] = []
  if (value.method !== 'Device.hello') errors.push('method must be "Device.hello"')
  if (value.id !== undefined) errors.push('Device.hello is an event and has no id')

  const params = value.params
  if (!isObject(params)) return { ok: false, errors: [...errors, 'params must be an object'] }

  // Versions come first: another version may change everything below.
  // A different protocol is a mismatch whatever `link` holds: a newer protocol may drop or rename it.
  const { protocol, link } = params
  if (typeof protocol !== 'number') {
    errors.push('params.protocol must be a number')
  } else if (protocol !== PROTOCOL_VERSION || (typeof link === 'number' && link !== LINK_VERSION)) {
    const linkSeen = typeof link === 'number' ? link : null
    errors.push(
      `version mismatch: protocol ${protocol}, link ${linkSeen}; expected protocol ${PROTOCOL_VERSION}, link ${LINK_VERSION}`,
    )
    return { ok: false, errors, versionMismatch: { protocol, link: linkSeen } }
  } else if (typeof link !== 'number') {
    errors.push('params.link must be a number')
  }

  const nonEmptyString = (object: JsonObject, key: string, path: string) => {
    if (typeof object[key] !== 'string' || object[key] === '') errors.push(`${path}.${key} must be a non-empty string`)
  }
  const nonNegativeInteger = (object: JsonObject, key: string, path: string) => {
    const field = object[key]
    if (!Number.isSafeInteger(field) || (field as number) < 0) {
      errors.push(`${path}.${key} must be a non-negative integer`)
    }
  }

  // SPEC-GAP: §5.3 doesn't say which strings may be empty. The ids may not: an empty one identifies nothing.
  nonEmptyString(params, 'connectionId', 'params')
  nonEmptyString(params, 'processId', 'params')

  const identity = params.identity
  if (!isObject(identity)) {
    errors.push('params.identity must be an object')
  } else {
    const path = 'params.identity'
    if (!(PLATFORMS as readonly unknown[]).includes(identity.platform)) {
      errors.push(`${path}.platform must be one of ${PLATFORMS.join(', ')}`)
    }
    nonEmptyString(identity, 'appId', path)
    nonEmptyString(identity, 'stableId', path)
    for (const key of ['name', 'model', 'osVersion']) {
      if (typeof identity[key] !== 'string') errors.push(`${path}.${key} must be a string`)
    }
    for (const key of ['simulatorUdid', 'avdName']) {
      if (identity[key] !== undefined && typeof identity[key] !== 'string') errors.push(`${path}.${key} must be a string`)
    }
    nonNegativeInteger(identity, 'pid', path)
  }

  const domains = params.domains
  if (!Array.isArray(domains)) {
    errors.push('params.domains must be an array')
  } else {
    const seen = new Set<string>()
    domains.forEach((domain: unknown, index) => {
      const path = `params.domains[${index}]`
      if (!isObject(domain)) {
        errors.push(`${path} must be an object`)
        return
      }
      if (typeof domain.name !== 'string' || !DOMAIN_NAME_PATTERN.test(domain.name)) {
        errors.push(`${path}.name must be a domain name`)
      } else if (seen.has(domain.name)) {
        errors.push(`${path}.name repeats ${domain.name}: names are unique per device`)
      } else {
        seen.add(domain.name)
      }
      nonNegativeInteger(domain, 'version', path)
    })
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: value as HelloMessage }
}

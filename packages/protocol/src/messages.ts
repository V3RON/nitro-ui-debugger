import type { ERROR_CODES } from './constants'

/** The JSON envelope of §5.2. One text frame carries exactly one {@link Message}. */

export type ErrorCode = (typeof ERROR_CODES)[number]

export type MethodName = `${string}.${string}`

/** Tool <-> hub only; the hub strips it before forwarding to a device. */
export type Address = {
  device?: string
  target?: string
}

export type ErrorObject = {
  code: ErrorCode
  message: string
}

export type RequestMessage = Address & {
  id: number
  method: MethodName
  params?: unknown
  /** Link channel ids this message refers to; payloads use {@link ChannelRef}. */
  channels?: string[]
}

export type ResponseMessage = Address & {
  id: number
  result?: unknown
  error?: ErrorObject
  channels?: string[]
}

export type EventMessage = Address & {
  method: MethodName
  params?: unknown
  channels?: string[]
}

export type Message = RequestMessage | ResponseMessage | EventMessage

/** Where a payload refers to a channel: an index into the message's `channels` (§5.2). */
export type ChannelRef = {
  channel: number
}

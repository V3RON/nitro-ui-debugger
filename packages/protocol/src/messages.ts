import type { ERROR_CODES } from './constants'

export type ErrorCode = (typeof ERROR_CODES)[number]

export type MethodName = `${string}.${string}`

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

export type ChannelRef = {
  channel: number
}

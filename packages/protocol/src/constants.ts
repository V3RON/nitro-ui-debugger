/** `Device.hello` `protocol` (§5.3). */
export const PROTOCOL_VERSION = 1
/** `Device.hello` `link`: the version of the binary channel format (§5.3, §5.4). */
export const LINK_VERSION = 1

export const DEFAULT_HUB_PORT = 9230
/** WebSocket paths on the hub (§5.1). */
export const DEVICE_PATH = '/device'
export const TOOL_PATH = '/tool'

/** The hub's timeout for a request to a device (§7.5). */
export const REQUEST_TIMEOUT_MS = 10_000
/** The hub's timeout for a request to a JS domain (§7.5). */
export const JS_REQUEST_TIMEOUT_MS = 5_000
/** A device's timeout for its own requests to the hub or tools (§7.5). */
export const DEVICE_REQUEST_TIMEOUT_MS = 10_000

/** The hub and the device each ping this often (§5.1). */
export const HEARTBEAT_INTERVAL_MS = 2_000
/** Each closes a socket that misses this many pongs in a row (§5.1). */
export const HEARTBEAT_MAX_MISSED_PONGS = 3

/** A device retries this long after its socket closes (§6.2). */
export const RECONNECT_DELAY_MS = 2_000

/** Largest JSON message, in UTF-8 bytes. Anything bigger goes through a channel (§5.1). */
export const MAX_JSON_MESSAGE_BYTES = 1024 * 1024
/** Receivers close the socket with {@link CLOSE_MESSAGE_TOO_BIG} above this (§5.1). */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024

export const CLOSE_MESSAGE_TOO_BIG = 1009
/** `protocol` or `link` in `Device.hello` doesn't match the hub's (§5.3). */
export const CLOSE_VERSION_MISMATCH = 4001
/** A device got no pong for {@link HEARTBEAT_MAX_MISSED_PONGS} intervals and gave the socket up (§5.1). */
export const CLOSE_HEARTBEAT_TIMEOUT = 4002

export const ERROR_CODES = ['TargetUnavailable', 'MethodNotFound', 'InvalidParams', 'Timeout', 'Internal'] as const

export const PLATFORMS = ['ios', 'android'] as const

/** Domain names third parties can't register (§5.3). */
export const RESERVED_DOMAINS = ['Device', 'Target', 'Hub', 'Log', 'Network', 'ViewTree', 'Screenshot'] as const

export const DOMAIN_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/
/** A link channel id (§5.4). */
export const CHANNEL_ID_PATTERN = /^[A-Za-z0-9-]{1,32}$/

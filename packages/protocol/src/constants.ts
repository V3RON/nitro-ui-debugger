export const PROTOCOL_VERSION = 1
export const LINK_VERSION = 1

export const DEFAULT_HUB_PORT = 9230
export const DEVICE_PATH = '/device'
export const TOOL_PATH = '/tool'

export const REQUEST_TIMEOUT_MS = 10_000
export const JS_REQUEST_TIMEOUT_MS = 5_000
export const DEVICE_REQUEST_TIMEOUT_MS = 10_000

export const HEARTBEAT_INTERVAL_MS = 2_000
export const HEARTBEAT_MAX_MISSED_PONGS = 3

export const RECONNECT_DELAY_MS = 2_000

export const MAX_JSON_MESSAGE_BYTES = 1024 * 1024
export const MAX_FRAME_BYTES = 16 * 1024 * 1024

export const CLOSE_MESSAGE_TOO_BIG = 1009
export const CLOSE_VERSION_MISMATCH = 4001
export const CLOSE_HEARTBEAT_TIMEOUT = 4002

export const ERROR_CODES = ['TargetUnavailable', 'MethodNotFound', 'InvalidParams', 'Timeout', 'Internal'] as const

export const PLATFORMS = ['ios', 'android'] as const

export const RESERVED_DOMAINS = ['Device', 'Target', 'Hub', 'Log', 'Network', 'ViewTree', 'Screenshot'] as const

export const DOMAIN_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/
export const CHANNEL_ID_PATTERN = /^[A-Za-z0-9-]{1,32}$/

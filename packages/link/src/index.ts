// Public entry: the link, its channels and the wire envelope. Runs anywhere with WHATWG streams.
// The Bun adapters are in "nitro-ui-debugger-link/bun".
// SPEC-GAP: `hello` carries a link version (`link: 1`, SPEC §5.4), but no package is named as its
// owner. simlock has no such constant, so none is exported here; the protocol package or the hub holds it.
export {
  createLink,
  LinkChannelError,
  type LinkChannel,
  type LinkChannelErrorReason,
  type LinkConnection,
  type LinkOptions,
} from "./link/index.js";
export {
  CHANNEL_WINDOW,
  encodeCredit,
  encodeEnvelope,
  encodeReset,
  ENVELOPE,
  isChannelId,
  isEnvelopeType,
  KIB,
  MAX_CHANNEL_NUMBER,
  MAX_DATA_BYTES,
  parseChannelId,
  parseCredit,
  parseEnvelope,
  parseResetReason,
  utf8Length,
  type EnvelopeType,
  type ParsedEnvelope,
  type ResetReason,
} from "./link/envelope.js";
export { SystemClock, type Clock, type TimerHandle } from "./ports/clock/index.js";
export type { IpcConnection, UplinkTransportConnection } from "./ports/link/index.js";
export type { Logger } from "./ports/logging/index.js";

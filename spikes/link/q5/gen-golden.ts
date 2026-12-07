// Q5 step 1: golden vectors from the TS envelope.ts (simlock e2a48daa, copied verbatim to
// extracted/src/link/envelope.ts). Run: bun q5/gen-golden.ts  -> q5/golden.json
import {
  ENVELOPE,
  encodeCredit,
  encodeEnvelope,
  encodeReset,
  isEnvelopeType,
  parseChannelId,
  parseCredit,
  parseEnvelope,
  parseResetReason,
  type EnvelopeType,
  type ResetReason,
} from "../extracted/src/link/envelope.js";

const hex = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("hex");
const unhex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));
const cases: Record<string, unknown>[] = [];

const NUMBERS = [0, 1, 2, 3, 0xff, 0x100, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff];
const big = new Uint8Array(64 * 1024);
for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 0xff;
const PAYLOADS = [new Uint8Array(0), new Uint8Array([0]), new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]), new TextEncoder().encode("abc123-XYZ"), big, new Uint8Array(64 * 1024 + 1).fill(0xa5)];

for (const type of Object.values(ENVELOPE) as EnvelopeType[]) {
  for (const number of NUMBERS) {
    for (const payload of type === ENVELOPE.DATA && [0, 1, 0xffffffff].includes(number) ? PAYLOADS : PAYLOADS.slice(0, 4)) {
      cases.push({ fn: "encodeEnvelope", type, number, payloadHex: hex(payload), bytesHex: hex(encodeEnvelope(type, number, payload)) });
    }
  }
}
// encodeEnvelope with the default (omitted) payload
cases.push({ fn: "encodeEnvelope", type: ENVELOPE.END, number: 0xffffffff, payloadHex: "", bytesHex: hex(encodeEnvelope(ENVELOPE.END, 0xffffffff)) });

for (const number of [0, 1, 0xffffffff]) {
  for (const amount of [0, 1, 65536, 4 * 1024 * 1024, 0x7fffffff, 0xffffffff]) {
    cases.push({ fn: "encodeCredit", number, amount, bytesHex: hex(encodeCredit(number, amount)) });
  }
}

const REASONS: ResetReason[] = ["aborted", "stalled", "not-accepted", "invalid"];
for (const number of [0, 2, 0xffffffff]) {
  for (const reason of REASONS) cases.push({ fn: "encodeReset", number, reason, bytesHex: hex(encodeReset(number, reason)) });
}

const PARSE_INPUTS = [
  "", "01", "0100", "010000", "01000000", // too short
  "0100000000", // OPEN 0, empty payload (exactly the header)
  "02ffffffff", "02ffffffff00", "06000000070104",
  "00000000010203", "07000000010203", "ff12345678abcdef", // unknown types still parse; isEnvelopeType says no
  "0500000003" + "00010000", hex(encodeEnvelope(ENVELOPE.DATA, 0x80000001, big)),
];
for (const inputHex of PARSE_INPUTS) {
  const p = parseEnvelope(unhex(inputHex));
  cases.push({ fn: "parseEnvelope", inputHex, result: p === undefined ? null : { type: p.type, number: p.number, payloadHex: hex(p.payload) } });
}

for (const payloadHex of ["", "00", "000000", "00000000", "00000001", "00010000", "ffffffff", "0000000000", "12345678"]) {
  const r = parseCredit(unhex(payloadHex));
  cases.push({ fn: "parseCredit", payloadHex, result: r === undefined ? null : r });
}

for (const payloadHex of ["", "00", "01", "02", "03", "04", "05", "ff", "0109", "0400"]) {
  const r = parseResetReason(unhex(payloadHex));
  cases.push({ fn: "parseResetReason", payloadHex, result: r === undefined ? null : r });
}

for (let t = 0; t <= 8; t++) cases.push({ fn: "isEnvelopeType", type: t, result: isEnvelopeType(t) });
cases.push({ fn: "isEnvelopeType", type: 255, result: isEnvelopeType(255) });

const IDS = ["", "a", "abc-123-XYZ", "0123456789abcdef0123456789abcdef", "0123456789abcdef0123456789abcdef0", "has space", "under_score", "dot.", "é", "ÿ"];
for (const id of IDS) {
  const r = parseChannelId(new TextEncoder().encode(id));
  cases.push({ fn: "parseChannelId", payloadHex: hex(new TextEncoder().encode(id)), result: r === undefined ? null : r });
}
for (const payloadHex of ["ff", "61ff62", "c3", "2d2d", "00"]) {
  const r = parseChannelId(unhex(payloadHex));
  cases.push({ fn: "parseChannelId", payloadHex, result: r === undefined ? null : r });
}

const out = new URL("./golden.json", import.meta.url).pathname;
await Bun.write(out, JSON.stringify(cases, null, 0).replace(/\},\{/g, "},\n{"));
const byFn: Record<string, number> = {};
for (const c of cases) byFn[c.fn as string] = (byFn[c.fn as string] ?? 0) + 1;
console.log(`wrote ${cases.length} cases to ${out}`, byFn);

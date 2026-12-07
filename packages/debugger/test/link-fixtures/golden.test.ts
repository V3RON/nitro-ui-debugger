// golden.json holds vectors recorded from packages/link's envelope.ts, which must still match them.
// The C++ test checks the same vectors against cpp/link/Envelope.hpp.
import { expect, test } from "bun:test";

import * as envelope from "../../../link/src/link/envelope.js";
import golden from "./golden.json";

const hex = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");
const unhex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));

function run(vector: Record<string, never>): [actual: unknown, expected: unknown] {
  const { fn, type, number, amount, reason, payloadHex, inputHex, bytesHex, result } = vector as any;
  switch (fn as string) {
    case "encodeEnvelope":
      return [hex(envelope.encodeEnvelope(type, number, unhex(payloadHex))), bytesHex];
    case "encodeCredit":
      return [hex(envelope.encodeCredit(number, amount)), bytesHex];
    case "encodeReset":
      return [hex(envelope.encodeReset(number, reason)), bytesHex];
    case "parseEnvelope": {
      const parsed = envelope.parseEnvelope(unhex(inputHex));
      return [parsed ? { type: parsed.type, number: parsed.number, payloadHex: hex(parsed.payload) } : null, result];
    }
    case "parseCredit":
      return [envelope.parseCredit(unhex(payloadHex)) ?? null, result];
    case "parseResetReason":
      return [envelope.parseResetReason(unhex(payloadHex)) ?? null, result];
    case "isEnvelopeType":
      return [envelope.isEnvelopeType(type), result];
    case "parseChannelId":
      return [envelope.parseChannelId(unhex(payloadHex)) ?? null, result];
    default:
      throw new Error(`unknown vector ${String(fn)}`);
  }
}

test("all 335 golden vectors match envelope.ts", () => {
  expect(golden.length).toBe(335);
  for (const vector of golden) {
    const [actual, expected] = run(vector as never);
    expect(actual).toEqual(expected);
  }
});

// SPIKE REPLACEMENT for simlock src/link/test-websocket.ts (original kept as test-websocket.orig.ts.txt).
// The original stands up simlock's `ws`-based WebSocketUplinkListenerFactory on node:http; this one
// stands up the Bun adapters from ../../../adapters/bun-ws.ts with the same return shape:
// worker = the dialing end (Bun client WebSocket), gateway = the accepting end (Bun.serve socket).
import type { UplinkTransportConnection } from "../ports/link/index.js";
import { bunPair } from "../../../adapters/bun-ws.js";

export async function startWebSocketPair(): Promise<{
  worker: UplinkTransportConnection;
  gateway: UplinkTransportConnection;
  close(): Promise<void>;
}> {
  const pair = await bunPair((process.env.CLIENT_MODE as "ack" | "none" | undefined) ?? "ack");
  return { worker: pair.client, gateway: pair.gateway, close: () => pair.close() };
}

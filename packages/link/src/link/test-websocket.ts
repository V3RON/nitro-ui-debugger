// Replaces simlock's src/link/test-websocket.ts, which stands up its `ws` adapters on node:http.
// Same return shape over the Bun adapters: worker = the dialing end, gateway = the accepting end.
import { bunPair } from "../../test/bun-pair.js";
import type { UplinkTransportConnection } from "../ports/link/index.js";

export function startWebSocketPair(): Promise<{
  worker: UplinkTransportConnection;
  gateway: UplinkTransportConnection;
  close(): Promise<void>;
}> {
  return bunPair();
}

import { bunPair } from "../../test/bun-pair.js";
import type { UplinkTransportConnection } from "../ports/link/index.js";

export function startWebSocketPair(): Promise<{
  worker: UplinkTransportConnection;
  gateway: UplinkTransportConnection;
  close(): Promise<void>;
}> {
  return bunPair();
}

// SPIKE-TRIMMED from simlock e2a48daa src/ports/link/index.ts: only what src/link and its tests import.
export { type IpcConnection, subscribeListener } from "./ipc.js";
export {
  createConnectionPair,
  type MemoryTransportConnection,
  type UplinkTransportConnection,
} from "./uplink.js";

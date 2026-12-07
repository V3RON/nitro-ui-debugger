// Spike: UplinkTransportConnection adapters for Bun's two WebSocket APIs.
//
// Server side (Bun.serve ServerWebSocket):
//   unsentBytes = ws.getBufferedAmount()  (uWS user-space send buffer; excludes the kernel socket buffer)
//   onSent      = fired from the `drain` handler (Bun calls it when a backpressured socket flushes).
//   write/writeBinary resolve at once when send() returns > 0 (fully handed to the kernel); when it
//   returns -1 (queued under backpressure) they resolve on a later `drain` once the queue ahead of
//   them has been flushed (FIFO estimate against getBufferedAmount()).
//   Mode "buffered" (above) is blind to the kernel send buffer and anything past it, so on a slow
//   network the scheduler sees ~0 unsent while MiBs wait in the kernel (Q3 measured it). Mode "ack"
//   uses the same ping/pong byte-count acknowledgement as the client (below) instead.
//
// Client side (global WebSocket in Bun 1.3.14):
//   `bufferedAmount` is always 0 (probed: 32 MiB sent to a peer that never reads still reports 0),
//   `send()` returns undefined and there is no drain/bufferedamountlow event. So there is no local
//   signal at all. Two modes:
//     "ack"  (default): unsentBytes = bytes sent - bytes the peer has acknowledged, where an ack is a
//            WebSocket ping whose payload is the running byte count; the peer's WebSocket stack
//            answers pong after parsing every frame sent before the ping (in-order TCP). At most
//            one ping is in flight. onSent fires on every pong. This is "unread by the peer's WS
//            layer", an over-estimate of "unsent", which is the safe direction for the scheduler.
//     "none": unsentBytes is always 0 and onSent fires after each send (microtask). The link's
//            credit window (4 MiB / channel) is then the only bound on what queues in Bun.
import type { ServerWebSocket } from "bun";

import type { UplinkTransportConnection } from "../extracted/src/ports/link/index.js";

type Listener<T extends unknown[] = []> = (...args: T) => void;

function byteLength(text: string): number {
  return Buffer.byteLength(text);
}

abstract class Base implements UplinkTransportConnection {
  protected readonly dataListeners = new Set<Listener<[string]>>();
  protected readonly binaryListeners = new Set<Listener<[Uint8Array]>>();
  protected readonly closeListeners = new Set<Listener>();
  protected readonly errorListeners = new Set<Listener<[Error]>>();
  protected readonly sentListeners = new Set<Listener>();
  // why: same contract as simlock's ws adapter: text that arrives before the first onData is held.
  readonly #pendingText: string[] = [];
  #closed = false;

  abstract get unsentBytes(): number;
  abstract write(contents: string): Promise<void>;
  abstract writeBinary(bytes: Uint8Array): Promise<void>;
  protected abstract closeSocket(): void;

  get closed(): boolean {
    return this.#closed;
  }

  onData(listener: Listener<[string]>): () => void {
    this.dataListeners.add(listener);
    for (const chunk of this.#pendingText.splice(0)) listener(chunk);
    return () => this.dataListeners.delete(listener);
  }
  onBinary(listener: Listener<[Uint8Array]>): () => void {
    this.binaryListeners.add(listener);
    return () => this.binaryListeners.delete(listener);
  }
  onClose(listener: Listener): () => void {
    if (this.#closed) {
      listener();
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }
  onError(listener: Listener<[Error]>): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }
  onSent(listener: Listener): () => void {
    this.sentListeners.add(listener);
    return () => this.sentListeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.closeSocket();
    this.markClosed();
  }

  /** feed from the socket */
  receive(message: string | Uint8Array): void {
    if (typeof message === "string") {
      if (this.dataListeners.size === 0) this.#pendingText.push(message);
      else for (const l of this.dataListeners) l(message);
      return;
    }
    for (const l of this.binaryListeners) l(message);
  }

  markClosed(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.onClosed();
    for (const l of this.closeListeners) l();
  }

  protected onClosed(): void {}

  protected fireSent(): void {
    for (const l of this.sentListeners) l();
  }
}

/** FIFO of writes not yet known to have left; resolved as the backlog shrinks. */
class Backlog {
  readonly #entries: { size: number; resolve: () => void }[] = [];
  #total = 0;
  get total(): number {
    return this.#total;
  }
  push(size: number): Promise<void> {
    this.#total += size;
    return new Promise((resolve) => this.#entries.push({ resolve, size }));
  }
  /** resolve the oldest writes until at most `remaining` bytes are still owed */
  settle(remaining: number): void {
    while (this.#entries.length > 0 && this.#total > remaining) {
      const e = this.#entries.shift()!;
      this.#total -= e.size;
      e.resolve();
    }
  }
  clear(): void {
    this.settle(-1);
  }
}

export interface ServerSocketData {
  conn?: BunServerTransport;
  role?: string;
}

export type ServerBackpressureMode = "buffered" | "ack";

export class BunServerTransport extends Base {
  readonly #ws: ServerWebSocket<ServerSocketData>;
  readonly #backlog = new Backlog();
  readonly #mode: ServerBackpressureMode;
  #sentTotal = 0;
  #ackedTotal = 0;
  #probeOut = false;
  drains = 0;
  probes = 0;

  constructor(ws: ServerWebSocket<ServerSocketData>, mode: ServerBackpressureMode = "buffered") {
    super();
    this.#ws = ws;
    this.#mode = mode;
    ws.data.conn = this;
  }

  /** diagnostics: uWS user-space send buffer, whatever the mode */
  get bufferedAmount(): number {
    return this.closed ? 0 : this.#ws.getBufferedAmount();
  }

  get unsentBytes(): number {
    if (this.closed) return 0;
    if (this.#mode === "ack") return this.#sentTotal - this.#ackedTotal;
    return this.#ws.getBufferedAmount();
  }

  write(contents: string): Promise<void> {
    return this.#send(contents, byteLength(contents));
  }

  writeBinary(bytes: Uint8Array): Promise<void> {
    return this.#send(bytes, bytes.length);
  }

  #send(data: string | Uint8Array, size: number): Promise<void> {
    if (this.closed) return Promise.resolve();
    const status = this.#ws.send(data);
    if (status === 0) return Promise.resolve(); // dropped: socket closing; close handler reports it
    if (this.#mode === "ack") {
      this.#sentTotal += size;
      const done = this.#backlog.push(size);
      this.#probe();
      return done;
    }
    if (status > 0 && this.#backlog.total === 0) return Promise.resolve();
    return this.#backlog.push(size); // -1: queued under backpressure
  }

  /** wire to Bun.serve({ websocket: { drain } }) */
  drained(): void {
    this.drains += 1;
    if (this.#mode === "ack") return;
    this.#backlog.settle(this.#ws.getBufferedAmount());
    this.fireSent();
  }

  #probe(): void {
    if (this.#probeOut || this.#sentTotal === this.#ackedTotal) return;
    this.#probeOut = true;
    this.probes += 1;
    this.#ws.ping(String(this.#sentTotal));
  }

  /** wire to Bun.serve({ websocket: { pong } }) */
  ponged(data: Uint8Array): void {
    const acked = Number(new TextDecoder().decode(data));
    if (!Number.isFinite(acked)) return;
    this.#probeOut = false;
    if (acked > this.#ackedTotal) this.#ackedTotal = acked;
    this.#backlog.settle(this.#sentTotal - this.#ackedTotal);
    this.fireSent();
    this.#probe();
  }

  protected closeSocket(): void {
    this.#ws.close();
  }
  protected override onClosed(): void {
    this.#backlog.clear();
  }
}

/** Bun.serve websocket handlers that route to BunServerTransport; `accept` gets each new one. */
export function bunServerHandlers(
  accept: (conn: BunServerTransport, ws: ServerWebSocket<ServerSocketData>) => void,
  mode: ServerBackpressureMode = "buffered",
) {
  return {
    open(ws: ServerWebSocket<ServerSocketData>) {
      accept(new BunServerTransport(ws, mode), ws);
    },
    pong(ws: ServerWebSocket<ServerSocketData>, data: Buffer) {
      ws.data.conn?.ponged(data);
    },
    message(ws: ServerWebSocket<ServerSocketData>, message: string | Buffer) {
      ws.data.conn?.receive(message);
    },
    drain(ws: ServerWebSocket<ServerSocketData>) {
      ws.data.conn?.drained();
    },
    close(ws: ServerWebSocket<ServerSocketData>) {
      ws.data.conn?.markClosed();
    },
  };
}

export type ClientBackpressureMode = "ack" | "none";

export class BunClientTransport extends Base {
  readonly #ws: WebSocket;
  readonly #mode: ClientBackpressureMode;
  readonly #backlog = new Backlog();
  #sentTotal = 0;
  #ackedTotal = 0;
  #probeOut = false;
  probes = 0;

  private constructor(ws: WebSocket, mode: ClientBackpressureMode) {
    super();
    this.#ws = ws;
    this.#mode = mode;
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (e) => {
      const d = e.data;
      this.receive(typeof d === "string" ? d : new Uint8Array(d as ArrayBuffer));
    });
    ws.addEventListener("pong", (e: Event) => this.#onPong((e as MessageEvent).data));
    ws.addEventListener("close", () => this.markClosed());
    ws.addEventListener("error", () => {
      const error = new Error("websocket error");
      for (const l of this.errorListeners) l(error);
      this.markClosed();
    });
  }

  static connect(url: string, mode: ClientBackpressureMode = "ack"): Promise<BunClientTransport> {
    const ws = new WebSocket(url);
    const conn = new BunClientTransport(ws, mode);
    return new Promise((resolve, reject) => {
      ws.addEventListener("open", () => resolve(conn), { once: true });
      ws.addEventListener("error", () => reject(new Error(`could not connect to ${url}`)), {
        once: true,
      });
    });
  }

  get unsentBytes(): number {
    if (this.closed || this.#mode === "none") return 0;
    return this.#sentTotal - this.#ackedTotal;
  }

  write(contents: string): Promise<void> {
    return this.#send(contents, byteLength(contents));
  }

  writeBinary(bytes: Uint8Array): Promise<void> {
    return this.#send(bytes, bytes.length);
  }

  #send(data: string | Uint8Array, size: number): Promise<void> {
    if (this.closed || this.#ws.readyState !== WebSocket.OPEN) return Promise.resolve();
    this.#ws.send(data);
    if (this.#mode === "none") {
      queueMicrotask(() => this.fireSent());
      return Promise.resolve();
    }
    this.#sentTotal += size;
    const done = this.#backlog.push(size);
    this.#probe();
    return done;
  }

  #probe(): void {
    if (this.#probeOut || this.#sentTotal === this.#ackedTotal) return;
    this.#probeOut = true;
    this.probes += 1;
    // Bun's client WebSocket has ping()/"pong" events; the DOM type does not declare them.
    (this.#ws as unknown as { ping(data: string): void }).ping(String(this.#sentTotal));
  }

  #onPong(data: unknown): void {
    const text =
      typeof data === "string"
        ? data
        : new TextDecoder().decode(data instanceof ArrayBuffer ? new Uint8Array(data) : (data as Uint8Array));
    const acked = Number(text);
    if (!Number.isFinite(acked)) return;
    this.#probeOut = false;
    if (acked > this.#ackedTotal) this.#ackedTotal = acked;
    this.#backlog.settle(this.#sentTotal - this.#ackedTotal);
    this.fireSent();
    this.#probe();
  }

  protected closeSocket(): void {
    this.#ws.close();
  }
  protected override onClosed(): void {
    this.#backlog.clear();
  }
}

/** Start a Bun server on a free port and dial it; resolves both ends of one connection. */
export async function bunPair(mode: ClientBackpressureMode = "ack", serverMode: ServerBackpressureMode = "buffered") {
  let accepted!: (c: BunServerTransport) => void;
  const serverSide = new Promise<BunServerTransport>((r) => (accepted = r));
  const server = Bun.serve<ServerSocketData>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      return srv.upgrade(req, { data: {} }) ? undefined : new Response("upgrade only", { status: 426 });
    },
    websocket: bunServerHandlers((c) => accepted(c), serverMode),
  });
  const client = await BunClientTransport.connect(`ws://127.0.0.1:${server.port}`, mode);
  const gateway = await serverSide;
  return {
    server,
    gateway,
    client,
    async close() {
      await client.close();
      await gateway.close();
      server.stop(true);
    },
  };
}

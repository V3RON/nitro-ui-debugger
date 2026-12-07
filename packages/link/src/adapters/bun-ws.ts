// `UplinkTransportConnection` over Bun's two WebSocket APIs (SPEC §5.4).
//
// `unsentBytes` is bytes sent minus bytes the peer acknowledged. An acknowledgement is a ping whose
// payload is the running byte count; the peer's WebSocket stack answers with the same payload after
// reading every frame sent before it. One ping is in flight at a time.
//
// The local buffer is not a usable signal: Bun's client `bufferedAmount` is always 0 (Bun 1.3.14), and
// the server's `getBufferedAmount()` does not see the kernel socket buffer, so JSON would wait behind
// bulk data on a slow network.
import type { ServerWebSocket } from "bun";

import type { UplinkTransportConnection } from "../ports/link/index.js";
import { subscribeListener } from "../ports/link/ipc.js";

const OPEN = 1;

abstract class AckTransport implements UplinkTransportConnection {
  readonly #dataListeners = new Set<(chunk: string) => void>();
  readonly #binaryListeners = new Set<(bytes: Uint8Array) => void>();
  readonly #closeListeners = new Set<() => void>();
  readonly #errorListeners = new Set<(error: Error) => void>();
  readonly #sentListeners = new Set<() => void>();
  readonly #pongListeners = new Set<() => void>();
  // why: the peer may write before this end has been handed to whoever reads it.
  readonly #pendingText: string[] = [];
  readonly #pendingBinary: Uint8Array[] = [];
  /** writes not yet acknowledged, oldest first; `end` is the byte count that covers the write */
  readonly #waiting: { readonly end: number; readonly resolve: () => void }[] = [];
  #sent = 0;
  #acked = 0;
  #probe: number | undefined;
  /** counts pinged and not yet acknowledged; a re-asked probe leaves its older ping here */
  readonly #outstanding = new Set<number>();
  #closed = false;

  /** hands one message to the socket; false if the socket did not take it */
  protected abstract transmit(data: string | Uint8Array, size: number): boolean;
  /** sends a ping; false if the socket did not take it */
  protected abstract ping(payload: string): boolean;
  protected abstract closeSocket(): void;

  get closed(): boolean {
    return this.#closed;
  }

  get unsentBytes(): number {
    return this.#closed ? 0 : this.#sent - this.#acked;
  }

  onData(listener: (chunk: string) => void): () => void {
    const unsubscribe = subscribeListener(this.#dataListeners, listener);
    for (const chunk of this.#pendingText.splice(0)) listener(chunk);
    return unsubscribe;
  }

  onBinary(listener: (bytes: Uint8Array) => void): () => void {
    const unsubscribe = subscribeListener(this.#binaryListeners, listener);
    for (const bytes of this.#pendingBinary.splice(0)) listener(bytes);
    return unsubscribe;
  }

  onClose(listener: () => void): () => void {
    if (this.#closed) {
      listener();
      return () => {};
    }
    return subscribeListener(this.#closeListeners, listener);
  }

  onError(listener: (error: Error) => void): () => void {
    return subscribeListener(this.#errorListeners, listener);
  }

  onSent(listener: () => void): () => void {
    return subscribeListener(this.#sentListeners, listener);
  }

  /** Every pong the peer sends, acknowledgement or not: proof the peer is alive (§5.1 heartbeat). */
  onPong(listener: () => void): () => void {
    return subscribeListener(this.#pongListeners, listener);
  }

  /** Sends a liveness ping (payload "hb", never a count); false if the socket did not take it. */
  heartbeat(): boolean {
    return !this.#closed && this.ping("hb");
  }

  /** resolves once the peer has acknowledged the message, or the connection closed */
  write(contents: string): Promise<void> {
    return this.#write(contents, Buffer.byteLength(contents));
  }

  writeBinary(bytes: Uint8Array): Promise<void> {
    return this.#write(bytes, bytes.length);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.closeSocket();
    this.handleClose();
  }

  #write(data: string | Uint8Array, size: number): Promise<void> {
    if (this.#closed || !this.transmit(data, size)) return Promise.resolve();
    this.#sent += size;
    // why: an empty message adds no bytes, so nothing would ever acknowledge it.
    if (this.#sent === this.#acked) return Promise.resolve();
    const done = new Promise<void>((resolve) => this.#waiting.push({ end: this.#sent, resolve }));
    this.sendProbe();
    return done;
  }

  protected sendProbe(): void {
    if (this.#closed || this.#probe !== undefined || this.#sent === this.#acked) return;
    this.#probe = this.#sent;
    if (this.ping(String(this.#sent))) this.#outstanding.add(this.#sent);
    else this.#probe = undefined;
  }

  protected handlePong(payload: string): void {
    for (const listener of this.#pongListeners) listener();
    if (this.#probe === undefined) return;
    // why: only a count we sent and the peer hasn't acknowledged counts. Bun's server sends empty
    // keepalive pings, and a peer may send pongs nobody asked for.
    const count = /^\d+$/.test(payload) ? Number(payload) : NaN;
    if (!this.#outstanding.has(count)) {
      // why: a peer may answer only the newest of several pings (RFC 6455 §5.5.3). A pong for
      // something newer than our probe means our probe's answer may never come: ask again.
      this.#probe = undefined;
      this.sendProbe();
      return;
    }
    this.#acked = count;
    this.#probe = undefined;
    for (const pinged of this.#outstanding) if (pinged <= count) this.#outstanding.delete(pinged);
    while (this.#waiting[0] !== undefined && this.#waiting[0].end <= this.#acked) {
      this.#waiting.shift()?.resolve();
    }
    for (const listener of this.#sentListeners) listener();
    this.sendProbe();
  }

  protected handleMessage(message: string | Uint8Array): void {
    if (typeof message === "string") {
      if (this.#dataListeners.size === 0) this.#pendingText.push(message);
      else for (const listener of this.#dataListeners) listener(message);
      return;
    }
    if (this.#binaryListeners.size === 0) this.#pendingBinary.push(message);
    else for (const listener of this.#binaryListeners) listener(message);
  }

  protected handleError(error: Error): void {
    for (const listener of this.#errorListeners) listener(error);
  }

  protected handleClose(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const entry of this.#waiting.splice(0)) entry.resolve();
    for (const listener of this.#closeListeners) listener();
  }
}

/** The accepting end: one `Bun.serve` WebSocket. Made by `bunWebSocketHandlers`. */
export class BunServerTransport extends AckTransport {
  readonly #ws: ServerWebSocket<unknown>;

  constructor(ws: ServerWebSocket<unknown>) {
    super();
    this.#ws = ws;
  }

  protected transmit(data: string | Uint8Array, size: number): boolean {
    if (this.#ws.readyState !== OPEN) return false;
    // SPEC-GAP: the spec does not say what a transport does when its socket refuses a message.
    // why: 0 on an open socket means Bun threw the message away (over `backpressureLimit`), except
    // for an empty message, which also returns 0. A connection with a hole in it must not go on.
    if (this.#ws.send(data) !== 0 || size === 0) return true;
    this.handleError(new Error("websocket dropped a message: over backpressureLimit"));
    this.#ws.terminate();
    this.handleClose();
    return false;
  }

  protected ping(payload: string): boolean {
    // why: Bun refuses a ping under backpressure; `drain` retries it.
    return this.#ws.ping(payload) !== 0;
  }

  protected closeSocket(): void {
    this.#ws.close();
  }

  /** @internal */
  readonly events = {
    close: (): void => this.handleClose(),
    drain: (): void => this.sendProbe(),
    message: (message: string | Buffer): void =>
      this.handleMessage(
        typeof message === "string"
          ? message
          : // why: a plain view, so that `slice` copies (`Buffer.slice` does not).
            new Uint8Array(message.buffer, message.byteOffset, message.byteLength),
      ),
    pong: (payload: Buffer): void => this.handlePong(payload.toString()),
  };
}

/**
 * The `websocket` handlers for `Bun.serve`. `accept` gets a transport for each new socket; call
 * `createLink` on it before returning to the event loop. `ws.data` is left to the caller.
 */
export function bunWebSocketHandlers<Data>(
  accept: (connection: BunServerTransport, ws: ServerWebSocket<Data>) => void,
) {
  const connections = new WeakMap<ServerWebSocket<Data>, BunServerTransport>();
  return {
    open(ws: ServerWebSocket<Data>): void {
      const connection = new BunServerTransport(ws);
      connections.set(ws, connection);
      accept(connection, ws);
    },
    message(ws: ServerWebSocket<Data>, message: string | Buffer): void {
      connections.get(ws)?.events.message(message);
    },
    pong(ws: ServerWebSocket<Data>, payload: Buffer): void {
      connections.get(ws)?.events.pong(payload);
    },
    drain(ws: ServerWebSocket<Data>): void {
      connections.get(ws)?.events.drain();
    },
    close(ws: ServerWebSocket<Data>): void {
      connections.get(ws)?.events.close();
    },
  };
}

/** The dialing end: Bun's `WebSocket` client. */
export class BunClientTransport extends AckTransport {
  readonly #ws: WebSocket;

  private constructor(ws: WebSocket) {
    super();
    this.#ws = ws;
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (event: MessageEvent) => {
      const data = event.data as string | ArrayBuffer;
      this.handleMessage(typeof data === "string" ? data : new Uint8Array(data));
    });
    // why: Bun's client has `ping()` and a "pong" event, which the DOM types do not declare.
    ws.addEventListener("pong" as "message", (event: MessageEvent) => {
      this.handlePong(new TextDecoder().decode(event.data as ArrayBuffer));
    });
    ws.addEventListener("close", () => this.handleClose());
    ws.addEventListener("error", () => {
      this.handleError(new Error("websocket error"));
      this.handleClose();
    });
  }

  /** resolves once the socket is open */
  static connect(url: string, options?: Bun.WebSocketOptions): Promise<BunClientTransport> {
    // why: Bun takes these options here; the DOM types only know `protocols`.
    const ws = new WebSocket(url, options as unknown as string[]);
    const connection = new BunClientTransport(ws);
    return new Promise((resolve, reject) => {
      // why: the URL stays out of the message; it may carry a token.
      const fail = () => reject(new Error("could not open the websocket"));
      ws.addEventListener("open", () => resolve(connection), { once: true });
      ws.addEventListener("error", fail, { once: true });
      ws.addEventListener("close", fail, { once: true });
    });
  }

  protected transmit(data: string | Uint8Array): boolean {
    if (this.#ws.readyState !== OPEN) return false;
    this.#ws.send(data as string | Uint8Array<ArrayBuffer>);
    return true;
  }

  protected ping(payload: string): boolean {
    (this.#ws as unknown as { ping(data: string): void }).ping(payload);
    return true;
  }

  protected closeSocket(): void {
    this.#ws.close();
  }
}

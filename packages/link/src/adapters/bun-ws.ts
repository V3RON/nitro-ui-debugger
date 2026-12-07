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
  readonly #pendingText: string[] = [];
  readonly #pendingBinary: Uint8Array[] = [];
  readonly #waiting: { readonly end: number; readonly resolve: () => void }[] = [];
  #sent = 0;
  #acked = 0;
  #probe: number | undefined;
  readonly #outstanding = new Set<number>();
  #closed = false;

  protected abstract transmit(data: string | Uint8Array, size: number): boolean;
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

  onPong(listener: () => void): () => void {
    return subscribeListener(this.#pongListeners, listener);
  }

  heartbeat(): boolean {
    return !this.#closed && this.ping("hb");
  }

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
    const count = /^\d+$/.test(payload) ? Number(payload) : NaN;
    if (!this.#outstanding.has(count)) {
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

export class BunServerTransport extends AckTransport {
  readonly #ws: ServerWebSocket<unknown>;

  constructor(ws: ServerWebSocket<unknown>) {
    super();
    this.#ws = ws;
  }

  protected transmit(data: string | Uint8Array, size: number): boolean {
    if (this.#ws.readyState !== OPEN) return false;
    if (this.#ws.send(data) !== 0 || size === 0) return true;
    this.handleError(new Error("websocket dropped a message: over backpressureLimit"));
    this.#ws.terminate();
    this.handleClose();
    return false;
  }

  protected ping(payload: string): boolean {
    return this.#ws.ping(payload) !== 0;
  }

  protected closeSocket(): void {
    this.#ws.close();
  }

  readonly events = {
    close: (): void => this.handleClose(),
    drain: (): void => this.sendProbe(),
    message: (message: string | Buffer): void =>
      this.handleMessage(
        typeof message === "string"
          ? message
          :
            new Uint8Array(message.buffer, message.byteOffset, message.byteLength),
      ),
    pong: (payload: Buffer): void => this.handlePong(payload.toString()),
  };
}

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
    ws.addEventListener("pong" as "message", (event: MessageEvent) => {
      this.handlePong(new TextDecoder().decode(event.data as ArrayBuffer));
    });
    ws.addEventListener("close", () => this.handleClose());
    ws.addEventListener("error", () => {
      this.handleError(new Error("websocket error"));
      this.handleClose();
    });
  }

  static connect(url: string, options?: Bun.WebSocketOptions): Promise<BunClientTransport> {
    const ws = new WebSocket(url, options as unknown as string[]);
    const connection = new BunClientTransport(ws);
    return new Promise((resolve, reject) => {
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

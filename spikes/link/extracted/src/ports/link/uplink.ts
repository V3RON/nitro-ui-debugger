// SPIKE-TRIMMED from simlock e2a48daa src/ports/link/uplink.ts: lines 52-63 (port types) and 198-337 (createConnectionPair + PairedConnection) verbatim.
import { subscribeListener, type IpcConnection } from "./ipc.js";

export interface UplinkTransportConnection extends IpcConnection {
  writeBinary(bytes: Uint8Array): Promise<void>;
  onBinary(listener: (bytes: Uint8Array) => void): () => void;
  readonly unsentBytes: number;
  onSent(listener: () => void): () => void;
}

export interface MemoryTransportConnection extends UplinkTransportConnection {
  hold(): void;
  release(): void;
  fail(error: Error): void;
}

export function createConnectionPair(): [MemoryTransportConnection, MemoryTransportConnection] {
  const left = new PairedConnection();
  const right = new PairedConnection();
  left.pair(right);
  right.pair(left);
  return [left, right];
}

type PairedMessage =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "binary"; readonly bytes: Uint8Array };

class PairedConnection implements MemoryTransportConnection {
  readonly #closeListeners = new Set<() => void>();
  readonly #dataListeners = new Set<(chunk: string) => void>();
  /** why: Buffered until the first `onData`, exactly as the WebSocket adapter does and as a real
   * socket does: the peer may write before this end has been handed to whoever reads it. */
  readonly #pending: string[] = [];
  readonly #errorListeners = new Set<(error: Error) => void>();
  readonly #binaryListeners = new Set<(bytes: Uint8Array) => void>();
  readonly #sentListeners = new Set<() => void>();
  readonly #queue: Array<{ message: PairedMessage; resolve: () => void; size: number }> = [];
  #unsent = 0;
  #held = false;
  #peer: PairedConnection | undefined;
  #closed = false;

  get closed(): boolean {
    return this.#closed;
  }

  pair(peer: PairedConnection): void {
    this.#peer = peer;
  }

  onData(listener: (chunk: string) => void): () => void {
    const unsubscribe = subscribeListener(this.#dataListeners, listener);
    if (this.#pending.length > 0) {
      const buffered = this.#pending.splice(0);
      for (const chunk of buffered) listener(chunk);
    }
    return unsubscribe;
  }

  onClose(listener: () => void): () => void {
    if (this.#closed) {
      // why: A listener attached after the close would otherwise never fire, and consumers attach
      // `onClose` after construction -- an in-memory pair can close in between.
      listener();
      return () => {};
    }
    return subscribeListener(this.#closeListeners, listener);
  }

  onError(listener: (error: Error) => void): () => void {
    return subscribeListener(this.#errorListeners, listener);
  }

  get unsentBytes(): number {
    return this.#unsent;
  }

  onBinary(listener: (bytes: Uint8Array) => void): () => void {
    return subscribeListener(this.#binaryListeners, listener);
  }

  onSent(listener: () => void): () => void {
    return subscribeListener(this.#sentListeners, listener);
  }

  hold(): void {
    this.#held = true;
  }

  release(): void {
    this.#held = false;
    while (this.#queue.length > 0) {
      const entry = this.#queue.shift();
      if (entry === undefined) break;
      this.#unsent -= entry.size;
      this.#deliver(entry.message);
      entry.resolve();
    }
    this.#unsent = 0;
    for (const listener of this.#sentListeners) listener();
  }

  fail(error: Error): void {
    for (const listener of this.#errorListeners) listener(error);
    void this.close();
  }

  async write(contents: string): Promise<void> {
    await this.#send({ kind: "text", text: contents }, Buffer.byteLength(contents));
  }

  async writeBinary(bytes: Uint8Array): Promise<void> {
    await this.#send({ kind: "binary", bytes }, bytes.length);
  }

  async #send(message: PairedMessage, size: number): Promise<void> {
    if (this.#closed) return;
    if (!this.#held) {
      this.#deliver(message);
      return;
    }
    this.#unsent += size;
    await new Promise<void>((resolve) => {
      this.#queue.push({ message, resolve, size });
    });
  }

  #deliver(message: PairedMessage): void {
    const peer = this.#peer;
    if (this.#closed || peer === undefined || peer.#closed) return;
    if (message.kind === "binary") {
      for (const listener of peer.#binaryListeners) listener(message.bytes);
      return;
    }
    if (peer.#dataListeners.size === 0) {
      peer.#pending.push(message.text);
      return;
    }
    for (const listener of peer.#dataListeners) listener(message.text);
  }

  async close(): Promise<void> {
    this.#close();
    const peer = this.#peer;
    if (peer !== undefined) peer.#close();
  }

  #close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#unsent = 0;
    for (const entry of this.#queue.splice(0)) entry.resolve();
    for (const listener of this.#closeListeners) listener();
  }
}

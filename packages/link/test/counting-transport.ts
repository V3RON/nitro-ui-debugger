// Counts the channel bytes (DATA payload) that go into and come out of a transport.
import { ENVELOPE } from "../src/link/envelope.js";
import type { UplinkTransportConnection } from "../src/ports/link/index.js";

const HEADER_BYTES = 5;

export class CountingTransport implements UplinkTransportConnection {
  dataIn = 0;
  dataOut = 0;
  /** runs after every DATA message in or out */
  onTraffic: () => void = () => {};
  /** runs as a text message is handed to the transport */
  onText: (contents: string) => void = () => {};

  constructor(readonly inner: UplinkTransportConnection) {}

  get closed() {
    return this.inner.closed;
  }
  get unsentBytes() {
    return this.inner.unsentBytes;
  }
  onData(listener: (chunk: string) => void) {
    return this.inner.onData(listener);
  }
  onClose(listener: () => void) {
    return this.inner.onClose(listener);
  }
  onError(listener: (error: Error) => void) {
    return this.inner.onError(listener);
  }
  onSent(listener: () => void) {
    return this.inner.onSent(listener);
  }
  onBinary(listener: (bytes: Uint8Array) => void) {
    return this.inner.onBinary((bytes) => {
      if (bytes[0] === ENVELOPE.DATA) {
        this.dataIn += bytes.length - HEADER_BYTES;
        this.onTraffic();
      }
      listener(bytes);
    });
  }
  write(contents: string) {
    this.onText(contents);
    return this.inner.write(contents);
  }
  writeBinary(bytes: Uint8Array) {
    if (bytes[0] === ENVELOPE.DATA) {
      this.dataOut += bytes.length - HEADER_BYTES;
      this.onTraffic();
    }
    return this.inner.writeBinary(bytes);
  }
  close() {
    return this.inner.close();
  }
}

// Shared helpers for the spike scripts.
import { SystemClock } from "../extracted/src/ports/clock/index.js";
import type { Logger } from "../extracted/src/ports/logging/index.js";
import type { UplinkTransportConnection } from "../extracted/src/ports/link/index.js";
import { createLink, type LinkConnection } from "../extracted/src/link/index.js";

export const KiB = 1024;
export const MiB = 1024 * KiB;

export class ConsoleLogger implements Logger {
  readonly warnings: string[] = [];
  constructor(readonly name: string) {}
  debug(): void {}
  info(): void {}
  warn(message: string): void {
    this.warnings.push(message);
    console.error(`[${this.name}] WARN ${message}`);
  }
  error(message: string): void {
    this.warnings.push(message);
    console.error(`[${this.name}] ERROR ${message}`);
  }
  child(): Logger {
    return this;
  }
}

export function link(transport: UplinkTransportConnection, end: "worker" | "gateway", name: string) {
  const logger = new ConsoleLogger(name);
  const l: LinkConnection = createLink(transport, { clock: new SystemClock(), end, logger });
  return { link: l, logger };
}

/** Deterministic pseudo-random bytes (xorshift32), so sender and receiver need not share a buffer. */
export function makeData(total: number, seed = 0x9e3779b9): Uint8Array {
  const out = new Uint8Array(total);
  const words = new Uint32Array(out.buffer, 0, Math.floor(total / 4));
  let x = seed >>> 0;
  for (let i = 0; i < words.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    words[i] = x >>> 0;
  }
  for (let i = words.length * 4; i < total; i++) out[i] = i & 0xff;
  return out;
}

export function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

export async function writeAll(
  writable: WritableStream<Uint8Array>,
  data: Uint8Array,
  chunk = 64 * KiB,
  onProgress?: (written: number) => void,
): Promise<void> {
  const writer = writable.getWriter();
  for (let offset = 0; offset < data.length; offset += chunk) {
    const piece = data.subarray(offset, Math.min(data.length, offset + chunk));
    await writer.write(piece);
    onProgress?.(offset + piece.length);
  }
  await writer.close();
}

export async function readAll(
  readable: ReadableStream<Uint8Array>,
  opts: { bytesPerSecond?: number; onProgress?: (read: number) => void } = {},
): Promise<{ length: number; hash: string }> {
  const reader = readable.getReader();
  const hasher = new Bun.CryptoHasher("sha256");
  let length = 0;
  const started = performance.now();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hasher.update(value);
    length += value.length;
    opts.onProgress?.(length);
    if (opts.bytesPerSecond !== undefined) {
      const due = started + (length / opts.bytesPerSecond) * 1000;
      const wait = due - performance.now();
      if (wait > 0) await Bun.sleep(wait);
    }
  }
  return { hash: hasher.digest("hex"), length };
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[at]!;
}

export function stats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const r = (n: number) => Math.round(n * 100) / 100;
  return { n: s.length, p50: r(percentile(s, 50)), p99: r(percentile(s, 99)), max: r(s[s.length - 1] ?? NaN) };
}

/** Read newline-delimited JSON from a child's stdout. */
export async function readJsonLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (value: Record<string, unknown>) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = stream.getReader();
  for (;;) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.trim() === "") continue;
      try {
        onLine(JSON.parse(line));
      } catch {
        console.error(`[child stdout] ${line}`);
      }
    }
  }
}

export function emit(value: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

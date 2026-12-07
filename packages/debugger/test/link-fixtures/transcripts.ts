// Drives the TypeScript link of packages/link through the cases of SPEC §5.4 with a fake clock and
// records, per side, every input and everything the side did in answer. The C++ link replays each
// side's inputs and must answer the same (test/cpp/link/transcript_test.cpp).
//
// Lines: `scenario <name>`, `<side> <op> <args>`, and under an op `= tx|ev|log <what>`.
// `w` dialed (odd channel numbers), `g` accepted (even). Both sit on the Bun adapter's
// acknowledgement transport over a fake socket, so pings and unsent bytes are part of the record.
import { BunServerTransport } from "../../../link/src/adapters/bun-ws.js";
import { createLink, type LinkChannel, type LinkConnection } from "../../../link/src/link/index.js";
import { FakeClock } from "../../../link/src/ports/clock/clock.js";

const KiB = 1024;
const MiB = 1024 * KiB;

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const unhex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));

function fnv1a(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash.toString(16);
}

/** `data <number> <len> <fill>` for a DATA of one repeated byte, else `bin <hex>` */
function describeFrame(bytes: Uint8Array): string {
  if (bytes[0] === 2 && bytes.length > 5 && bytes.subarray(5).every((b) => b === bytes[5])) {
    const number = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
    return `data ${number} ${bytes.length - 5} ${bytes[5]}`;
  }
  return `bin ${hex(bytes)}`;
}

function dataFrame(number: number, length: number, fill: number): Uint8Array {
  const bytes = new Uint8Array(5 + length).fill(fill);
  bytes[0] = 2;
  new DataView(bytes.buffer).setUint32(1, number);
  return bytes;
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

const reasonOf = (error: unknown) => (error as { reason?: string }).reason ?? String(error);

interface Held {
  channel: LinkChannel;
  writer?: WritableStreamDefaultWriter<Uint8Array>;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
}

/** what a side's socket carried and its peer has not been given */
type Wire = { kind: "binary"; bytes: Uint8Array } | { kind: "ping"; payload: string };

class Side {
  readonly clock = new FakeClock(1_000_000);
  readonly link: LinkConnection;
  readonly outgoing: Wire[] = [];
  /** answers of operations, by operation name */
  readonly results = new Map<string, string>();
  readonly #transport: BunServerTransport;
  readonly #channels = new Map<string, Held>();
  #tx: string[] = [];
  #ev: string[] = [];
  #log: string[] = [];
  #ids = 0;

  constructor(
    readonly name: "w" | "g",
    readonly lines: string[],
  ) {
    const socket = {
      readyState: 1,
      send: (data: string | Uint8Array) => {
        if (typeof data === "string") this.#tx.push(`text ${data}`);
        else {
          this.#tx.push(describeFrame(data));
          this.outgoing.push({ kind: "binary", bytes: data.slice() });
        }
        return data.length;
      },
      ping: (payload: string) => {
        this.#tx.push(`ping ${payload}`);
        this.outgoing.push({ kind: "ping", payload });
        return 1;
      },
      close: () => {},
      terminate: () => {},
    };
    this.#transport = new BunServerTransport(socket as never);
    const note = (message: string) => void this.#log.push(message);
    this.link = createLink(this.#transport, {
      clock: this.clock,
      end: name === "w" ? "worker" : "gateway",
      generateId: () => `${name}${(this.#ids += 1)}`,
      logger: { debug: () => {}, info: () => {}, warn: note, error: note } as never,
    });
  }

  async #step(op: string, run: () => void): Promise<void> {
    this.lines.push(`${this.name} ${op}`);
    run();
    await settle();
    for (const tx of this.#tx.splice(0)) this.lines.push(`= tx ${tx}`);
    for (const ev of this.#ev.splice(0)) this.lines.push(`= ev ${ev}`);
    for (const log of this.#log.splice(0)) this.lines.push(`= log ${log}`);
  }

  #answer(op: string, event: string, result: string): void {
    this.results.set(op, result);
    this.#ev.push(`${event} ${op} ${result}`);
  }

  #held(id: string): Held {
    const held = this.#channels.get(id);
    if (!held) throw new Error(`${this.name} has no channel ${id}`);
    return held;
  }

  #opened(op: string): void {
    this.link.openChannel({ signal: new AbortController().signal }).then(
      (channel) => {
        this.#channels.set(channel.id, { channel });
        this.#answer(op, "opened", channel.id);
      },
      (error: unknown) => this.#answer(op, "opened", reasonOf(error)),
    );
  }

  #write(id: string, op: string, length: number, fill: number): void {
    const held = this.#held(id);
    held.writer ??= held.channel.writable.getWriter();
    held.writer.write(new Uint8Array(length).fill(fill)).then(
      () => this.#answer(op, "done", "ok"),
      (error: unknown) => this.#answer(op, "done", reasonOf(error)),
    );
  }

  open(op: string) {
    return this.#step(`open ${op}`, () => this.#opened(op));
  }
  accept(id: string) {
    return this.#step(`accept ${id}`, () => {
      try {
        this.#channels.set(id, { channel: this.link.acceptChannel(id) });
        this.#ev.push(`accepted ${id}`);
      } catch {
        this.#ev.push(`refused ${id}`);
      }
    });
  }
  write(id: string, op: string, length: number, fill: number) {
    return this.#step(`write ${id} ${op} ${length} ${fill}`, () => this.#write(id, op, length, fill));
  }
  /** a write and then `count` texts of `size` bytes, before the link gets to send anything */
  burst(id: string, op: string, length: number, count: number, size: number, other = "-") {
    return this.#step(`burst ${id} ${op} ${length} ${count} ${size} ${other}`, () => {
      this.#write(id, op, length, 7);
      if (other !== "-") this.#write(other, `${op}x`, length, 8);
      for (let i = 0; i < count; i++) void this.link.write("x".repeat(size));
    });
  }
  end(id: string, op: string) {
    return this.#step(`end ${id} ${op}`, () => {
      const held = this.#held(id);
      held.writer ??= held.channel.writable.getWriter();
      held.writer.close().then(
        () => this.#answer(op, "done", "ok"),
        (error: unknown) => this.#answer(op, "done", reasonOf(error)),
      );
    });
  }
  wait(id: string, op: string) {
    return this.#step(`wait ${id} ${op}`, () => {
      this.#held(id)
        .channel.whenCredit()
        .then(
          () => this.#answer(op, "done", "ok"),
          (error: unknown) => this.#answer(op, "done", reasonOf(error)),
        );
    });
  }
  credit(id: string) {
    return this.#step(`credit ${id}`, () => this.#ev.push(`credit ${id} ${this.#held(id).channel.credit}`));
  }
  abort(id: string) {
    return this.#step(`abort ${id}`, () => this.#held(id).channel.abort());
  }
  read(id: string, op: string) {
    return this.#step(`read ${id} ${op}`, () => {
      const held = this.#held(id);
      held.reader ??= held.channel.readable.getReader();
      held.reader.read().then(
        ({ value, done }) => this.#answer(op, "read", done ? "end" : `data ${value.length} ${fnv1a(value)}`),
        (error: unknown) => this.#answer(op, "read", `error ${reasonOf(error)}`),
      );
    });
  }
  stop(id: string) {
    return this.#step(`stop ${id}`, () => {
      const held = this.#held(id);
      held.reader ??= held.channel.readable.getReader();
      void held.reader.cancel().catch(() => {});
    });
  }
  text(json: string) {
    return this.#step(`text ${json}`, () => void this.link.write(json));
  }
  recv(bytes: Uint8Array) {
    return this.#step(`recv ${describeFrame(bytes)}`, () => this.#transport.events.message(Buffer.from(bytes)));
  }
  pong(payload: string) {
    return this.#step(`pong ${payload}`, () => this.#transport.events.pong(Buffer.from(payload)));
  }
  advance(ms: number) {
    return this.#step(`advance ${ms}`, () => this.clock.advance(ms));
  }
  close() {
    return this.#step("close", () => void this.#transport.close());
  }
  unsent() {
    return this.#step("unsent", () => this.#ev.push(`unsent ${this.#transport.unsentBytes}`));
  }
}

class Net {
  readonly w: Side;
  readonly g: Side;

  constructor(lines: string[]) {
    this.w = new Side("w", lines);
    this.g = new Side("g", lines);
  }

  /**
   * Carries what each side sent to the other, in order, until both are quiet. A ping is answered by
   * the peer's socket once it has read what came before. `holdPongs` loses those answers.
   */
  async flush(options: { holdPongs?: boolean } = {}): Promise<void> {
    const { w, g } = this;
    while (w.outgoing.length > 0 || g.outgoing.length > 0) {
      for (const [from, to] of [
        [w, g],
        [g, w],
      ] as const) {
        const next = from.outgoing.shift();
        if (!next) continue;
        if (next.kind === "binary") await to.recv(next.bytes);
        else if (!options.holdPongs) await from.pong(next.payload);
      }
    }
  }

  /** reads `id` on `side` until its end or an error */
  async drain(side: Side, id: string, prefix: string): Promise<void> {
    for (let i = 0; ; i++) {
      const op = `${prefix}${i}`;
      await side.read(id, op);
      await this.flush();
      const result = side.results.get(op);
      if (result === undefined) throw new Error(`read ${op} never resolved`);
      if (!result.startsWith("data")) return;
    }
  }

  /** w opens a channel, g accepts it */
  async channel(op = "o"): Promise<string> {
    await this.w.open(op);
    const id = this.w.results.get(op)!;
    await this.flush();
    await this.g.accept(id);
    return id;
  }
}

const scenarios: Record<string, (net: Net) => Promise<void>> = {
  async "open, data and end in both directions"(net) {
    const { w, g } = net;
    await w.open("a");
    await w.text('{"id":1,"result":{"body":{"channel":0}},"channels":["w1"]}');
    await g.open("b");
    await net.flush();
    await g.accept("w1");
    await g.accept("w1");
    await w.accept("g2");
    await w.accept("g1");
    await w.write("w1", "write1", 100, 7);
    await w.end("w1", "end1");
    await net.flush();
    await net.drain(g, "w1", "r");
    await g.end("w1", "end2");
    await net.flush();
    await g.write("g1", "write2", 70_000, 9);
    await g.end("g1", "end3");
    await net.flush();
    await net.drain(w, "g1", "s");
    await w.end("g1", "end4");
    await net.flush();
    await w.read("w1", "after");
    await w.unsent();
    await g.unsent();
  },

  async "credit paces a transfer larger than the window"(net) {
    const { w, g } = net;
    const id = await net.channel();
    await w.write(id, "big", 6 * MiB, 1);
    await w.write(id, "more", 100_000, 2);
    await w.credit(id);
    await net.flush();
    await w.wait(id, "wait1");
    await w.credit(id);
    for (let i = 0; i < 40; i++) {
      await g.read(id, `r${i}`);
      await net.flush();
    }
    await w.credit(id);
    await w.end(id, "end");
    await net.flush();
    await net.drain(g, id, "rest");
    await g.end(id, "gend");
    await net.flush();
  },

  async "small pieces are packed into chunks and granted"(net) {
    const { w, g } = net;
    const id = await net.channel();
    for (let i = 1; i <= 8; i++) await w.write(id, `w${i}`, 20_000, i);
    await net.flush();
    await g.read(id, "r1");
    await net.flush();
    await g.read(id, "r2");
    await net.flush();
    await g.read(id, "r3");
    await net.flush();
    await g.read(id, "waiting");
    await w.write(id, "w9", 10, 9);
    await net.flush();
    await g.read(id, "tail");
    await w.end(id, "end");
    await net.flush();
    await g.read(id, "after");
    await g.end(id, "gend");
    await net.flush();
  },

  async "the reader stops the writer"(net) {
    const { w, g } = net;
    const id = await net.channel();
    await w.write(id, "big", 6 * MiB, 3);
    await net.flush();
    await g.read(id, "r1");
    await g.stop(id);
    await net.flush();
    await w.write(id, "late", 10, 1);
    await w.wait(id, "waitLate");
    await w.credit(id);
    await g.read(id, "r2");
    await g.end(id, "gend");
    await net.flush();
    await w.read(id, "wr");
    await w.unsent();
  },

  async "stop with data still queued, then a second stop"(net) {
    const { w, g } = net;
    const id = await net.channel();
    await w.write(id, "big", 1 * MiB, 3);
    await g.stop(id);
    await net.flush({ holdPongs: true });
    await w.recv(unhex("0400000001"));
    await net.flush();
  },

  async "the writer aborts"(net) {
    const { w, g } = net;
    const id = await net.channel();
    await g.read(id, "pending");
    await w.write(id, "big", 1 * MiB, 4);
    await w.abort(id);
    await net.flush();
    await g.read(id, "after");
    await w.write(id, "late", 10, 1);
    await w.read(id, "own");
    await w.abort(id);
  },

  async "the reader aborts under a waiting writer"(net) {
    const { w, g } = net;
    const id = await net.channel();
    await w.write(id, "big", 6 * MiB, 5);
    await w.wait(id, "waiting");
    await g.abort(id);
    await net.flush();
    await w.wait(id, "after");
    // late traffic for a number this side no longer holds is dropped without a word
    await g.recv(dataFrame(1, 10, 1));
    await w.recv(unhex("050000000100000001"));
  },

  async "a 65th channel waits, and a 65th OPEN is dropped"(net) {
    const { w, g } = net;
    for (let i = 1; i <= 65; i++) await w.open(`o${i}`);
    await w.open("o66");
    await net.flush();
    await g.recv(unhex("01000003e978"));
    await g.accept("w1");
    await g.accept("w2");
    await w.end("w1", "end1");
    await net.flush();
    await g.end("w1", "end2");
    await net.flush();
    await g.abort("w2");
    await net.flush();
    await w.open("o67");
    await w.close();
  },

  async "a channel nobody accepts is reset after 30 s"(net) {
    const { w, g } = net;
    await w.open("a");
    await w.write("w1", "write", 100, 6);
    await net.flush();
    await g.advance(29_999);
    await g.advance(1);
    await net.flush();
    await g.accept("w1");
    await w.write("w1", "late", 1, 1);
    await w.wait("w1", "lateWait");
    // accepted in time: no timer is left
    await w.open("b");
    await net.flush();
    await g.accept("w2");
    await g.advance(60_000);
  },

  async "a writer waiting 60 s for credit stalls"(net) {
    const { w, g } = net;
    const id = await net.channel();
    await w.write(id, "big", 5 * MiB, 7);
    await net.flush();
    await w.advance(59_999);
    await w.credit(id);
    await w.advance(1);
    await net.flush();
    await g.read(id, "r");
  },

  async "a whenCredit stalls, and credit restarts the wait"(net) {
    const { w, g } = net;
    const id = await net.channel();
    await w.write(id, "window", 4 * MiB, 8);
    await net.flush();
    await w.wait(id, "first");
    await w.advance(59_000);
    await g.read(id, "r1");
    await net.flush();
    await w.advance(59_000);
    await w.write(id, "more", 1 * MiB, 9);
    await net.flush();
    await w.advance(59_999);
    await w.advance(1);
    await net.flush();
  },

  async "data not yet acknowledged does not count toward the stall"(net) {
    const { w } = net;
    const id = await net.channel();
    await w.write(id, "big", 5 * MiB, 7);
    await net.flush({ holdPongs: true });
    await w.advance(120_000);
    await w.unsent();
    await w.pong("65541");
    await net.flush();
    await w.advance(60_000);
    await net.flush();
  },

  async "the stall wait starts when the last data is handed to an idle socket"(net) {
    const { w } = net;
    const id = await net.channel();
    await w.write(id, "most", 4 * MiB - 64 * KiB, 1);
    await net.flush();
    // one DATA fills the window, and one byte is left waiting for credit
    await w.write(id, "rest", 64 * KiB + 1, 2);
    await w.advance(30_000);
    await net.flush();
    await w.advance(29_999);
    await w.credit(id);
    await w.advance(1);
    await net.flush();
  },

  async "bulk stops at the unsent mark and shares with priority traffic"(net) {
    const { w } = net;
    const id = await net.channel();
    await w.burst(id, "one", 1 * MiB, 40, 8192);
    await w.unsent();
    await w.text('{"method":"Log.entry"}');
    await net.flush();
    const second = await net.channel("p");
    await w.burst(id, "two", 300_000, 3, 70_000, second);
    await net.flush();
    await w.unsent();
  },

  async "pongs for other pings re-ask"(net) {
    const { w } = net;
    const id = await net.channel();
    await w.write(id, "a", 10, 1);
    await w.text('{"a":1}');
    await w.pong("hb");
    await w.unsent();
    await w.pong("");
    await w.pong("999999");
    await w.pong("7");
    await w.unsent();
    // the answer to an older ping than the one in flight still counts
    await w.pong("7");
    await w.unsent();
    w.outgoing.splice(0);
    await w.write(id, "b", 1 * MiB, 2);
    await w.pong("hb");
    await w.unsent();
    await net.flush();
  },

  async "a closed link fails every channel"(net) {
    const { w, g } = net;
    const id = await net.channel();
    await g.read(id, "pending");
    await w.write(id, "big", 5 * MiB, 1);
    await w.wait(id, "waiting");
    await net.flush();
    await w.close();
    await g.close();
    await w.write(id, "late", 1, 1);
    await w.read(id, "lateRead");
    await w.open("late");
    await w.unsent();
    await w.pong("5");
    await g.read(id, "buffered");
  },

  async "peer rule breaks reset only their channel"(net) {
    const { w, g } = net;
    // forged OPENs and unreadable frames
    await g.recv(unhex("0100"));
    await g.recv(unhex("0700000001"));
    await g.recv(unhex("000000000100"));
    await g.recv(unhex("010000000278"));
    await g.recv(unhex("010000000078"));
    await g.recv(unhex("01000000016120"));
    await g.recv(unhex("010000000161"));
    await g.recv(unhex("010000000162"));
    await g.recv(unhex("010000000361"));
    await g.recv(unhex("02000000fd00"));
    await g.accept("a");
    await g.recv(dataFrame(1, 64 * KiB + 1, 1));
    await net.flush();
    await g.recv(unhex("010000000163"));
    // DATA and END after END
    await g.recv(unhex("010000000562"));
    await g.accept("b");
    await g.recv(unhex("0300000005"));
    await g.recv(dataFrame(5, 1, 1));
    await net.flush();
    await g.recv(unhex("010000000763"));
    await g.accept("c");
    await g.recv(unhex("0300000007"));
    await g.recv(unhex("0300000007"));
    // past the window
    await g.recv(unhex("010000000964"));
    await g.accept("d");
    for (let i = 0; i < 64; i++) await g.recv(dataFrame(9, 64 * KiB, 2));
    await g.recv(dataFrame(9, 1, 2));
    // an unknown reset reason, and a reset that frees an ended number
    await g.recv(unhex("010000000b65"));
    await g.recv(unhex("060000000bff"));
    await g.accept("e");
    await g.recv(unhex("010000000b66"));
    g.outgoing.splice(0);
    // credit rules on our own channel
    await w.open("a");
    await w.open("b");
    await w.open("c");
    await w.recv(unhex("050000000100000000"));
    await w.recv(unhex("050000000300000001"));
    await w.recv(unhex("05000000050001"));
    w.outgoing.splice(0);
  },
};

export async function record(): Promise<string> {
  const lines: string[] = [];
  for (const [name, run] of Object.entries(scenarios)) {
    lines.push(`scenario ${name}`);
    await run(new Net(lines));
  }
  return `${lines.join("\n")}\n`;
}

export const TRANSCRIPTS = new URL("./transcripts.txt", import.meta.url);

if (import.meta.main) {
  const text = await record();
  await Bun.write(TRANSCRIPTS, text);
  console.log(`wrote ${Object.keys(scenarios).length} scenarios, ${text.split("\n").length - 1} lines`);
}

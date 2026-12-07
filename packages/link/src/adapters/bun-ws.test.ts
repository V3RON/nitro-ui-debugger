import type { ServerWebSocket } from "bun";
import { afterEach, describe, expect, it } from "bun:test";

import { bunPair } from "../../test/bun-pair.js";
import { CountingTransport } from "../../test/counting-transport.js";
import { throttleProxy } from "../../test/throttle-proxy.js";
import { createLink } from "../link/index.js";
import { drain, KiB, MiB, patternHash, pump, RecordingLogger, signal } from "../link/testing.js";
import { SystemClock } from "../ports/clock/index.js";
import type { UplinkTransportConnection } from "../ports/link/index.js";
import { BunClientTransport, BunServerTransport } from "./bun-ws.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function pairOf(options: Parameters<typeof bunPair>[0] = {}) {
  const pair = await bunPair(options);
  cleanups.push(() => pair.close());
  return pair;
}

async function until(condition: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(1);
  }
}

function linkOver(transport: UplinkTransportConnection, end: "worker" | "gateway") {
  const logger = new RecordingLogger();
  const link = createLink(transport, { clock: new SystemClock(), end, logger });
  return { link, logger };
}

/** a server socket that records what is sent and answers nothing by itself */
function fakeSocket(options: { refusePings?: number } = {}) {
  const sent: (string | Uint8Array)[] = [];
  const pings: string[] = [];
  let refuse = options.refusePings ?? 0;
  const socket = {
    readyState: 1,
    send(data: string | Uint8Array) {
      sent.push(data);
      return data.length;
    },
    ping(payload: string) {
      if (refuse > 0) {
        refuse -= 1;
        return 0;
      }
      pings.push(payload);
      return payload.length;
    },
    close() {},
    terminate() {},
  };
  const transport = new BunServerTransport(socket as unknown as ServerWebSocket<unknown>);
  const pong = (payload: string) => transport.events.pong(Buffer.from(payload));
  return { transport, sent, pings, pong };
}

async function stateOf(promise: Promise<unknown>): Promise<"resolved" | "pending"> {
  return Promise.race([
    promise.then(() => "resolved" as const),
    Bun.sleep(1).then(() => "pending" as const),
  ]);
}

describe("bun adapters: acknowledgement", () => {
  it("counts bytes as unsent until a pong echoes them, with one ping in flight", async () => {
    const { transport, pings, pong } = fakeSocket();
    let sentEvents = 0;
    transport.onSent(() => (sentEvents += 1));

    const first = transport.writeBinary(new Uint8Array(10));
    const second = transport.write("é");

    expect(transport.unsentBytes).toBe(12);
    expect(pings).toEqual(["10"]);
    expect(await stateOf(first)).toBe("pending");

    pong("10");

    expect(transport.unsentBytes).toBe(2);
    expect(pings).toEqual(["10", "12"]);
    expect(await stateOf(first)).toBe("resolved");
    expect(await stateOf(second)).toBe("pending");

    pong("12");

    expect(transport.unsentBytes).toBe(0);
    expect(sentEvents).toBe(2);
    expect(await stateOf(second)).toBe("resolved");
  });

  it("ignores a pong that does not answer the ping in flight", () => {
    const { transport, pings, pong } = fakeSocket();
    void transport.writeBinary(new Uint8Array(10));
    void transport.writeBinary(new Uint8Array(10));

    // A count never pinged acknowledges nothing; the unmatched pong only asks again.
    pong("20");
    expect(transport.unsentBytes).toBe(20);
    // Bun's own keepalive pings are empty, and so are their pongs.
    pong("");
    pong("junk");

    expect(transport.unsentBytes).toBe(20);
    // Each unmatched pong asks again, with the current count.
    expect(pings).toEqual(["10", "20", "20", "20"]);
  });

  it("asks again when the peer answers only a newer ping, and accepts the late answer too", () => {
    const { transport, pings, pong } = fakeSocket();
    let pongs = 0;
    transport.onPong(() => (pongs += 1));
    void transport.writeBinary(new Uint8Array(10));
    void transport.writeBinary(new Uint8Array(10));

    // The peer answered a heartbeat but never our probe "10".
    expect(transport.heartbeat()).toBe(true);
    pong("hb");
    expect(pings).toEqual(["10", "hb", "20"]);
    pong("20");
    expect(transport.unsentBytes).toBe(0);
    // A late answer to the old probe changes nothing.
    pong("10");
    expect(transport.unsentBytes).toBe(0);
    expect(pongs).toBe(3);
  });

  it("pings again on drain when the socket refused the ping", () => {
    const { transport, pings, pong } = fakeSocket({ refusePings: 1 });
    void transport.writeBinary(new Uint8Array(10));
    expect(pings).toEqual([]);

    transport.events.drain();
    pong("10");

    expect(pings).toEqual(["10"]);
    expect(transport.unsentBytes).toBe(0);
  });

  it("resolves an empty write without waiting for a pong", async () => {
    const { transport } = fakeSocket();

    expect(await stateOf(transport.write(""))).toBe("resolved");
  });

  it("resolves pending writes when the connection closes", async () => {
    const { transport } = fakeSocket();
    let closes = 0;
    transport.onClose(() => (closes += 1));
    const write = transport.writeBinary(new Uint8Array(10));

    await transport.close();
    transport.events.close();

    expect(await stateOf(write)).toBe("resolved");
    expect(transport.unsentBytes).toBe(0);
    expect(closes).toBe(1);
  });

  it("holds messages that arrive before their listener", () => {
    const { transport } = fakeSocket();
    transport.events.message("early");
    transport.events.message(Buffer.from([1, 2, 3]));
    const text: string[] = [];
    const binary: number[][] = [];

    transport.onData((chunk) => text.push(chunk));
    transport.onBinary((bytes) => binary.push([...bytes]));

    expect(text).toEqual(["early"]);
    expect(binary).toEqual([[1, 2, 3]]);
  });
});

describe("bun adapters: over a real WebSocket", () => {
  it("carries text and binary both ways", async () => {
    const { worker, gateway } = await pairOf();
    const atGateway: (string | number)[] = [];
    const atWorker: (string | number)[] = [];
    gateway.onData((text) => atGateway.push(text));
    gateway.onBinary((bytes) => atGateway.push(bytes.length));
    worker.onData((text) => atWorker.push(text));
    worker.onBinary((bytes) => atWorker.push(bytes.length));

    await worker.write("worker→gateway é");
    await worker.writeBinary(new Uint8Array(70_000));
    await gateway.write("gateway→worker ü");
    await gateway.writeBinary(new Uint8Array(5));
    await until(() => atGateway.length === 2 && atWorker.length === 2);

    expect(atGateway).toEqual(["worker→gateway é", 70_000]);
    expect(atWorker).toEqual(["gateway→worker ü", 5]);
  });

  for (const end of ["worker", "gateway"] as const) {
    it(`unsentBytes on the ${end} rises under an 8 MiB burst and returns to 0`, async () => {
      const connection = (await pairOf())[end];
      let sentEvents = 0;
      connection.onSent(() => (sentEvents += 1));
      const chunk = new Uint8Array(64 * KiB);

      const writes = Array.from({ length: 128 }, () => connection.writeBinary(chunk));
      // Nothing can be acknowledged before this code yields.
      expect(connection.unsentBytes).toBe(8 * MiB);
      await Promise.all(writes);

      expect(connection.unsentBytes).toBe(0);
      expect(sentEvents).toBeGreaterThan(0);
    });
  }

  it("carries a 4 MiB channel each way at once under a link", async () => {
    const pair = await pairOf();
    const worker = linkOver(pair.worker, "worker");
    const gateway = linkOver(pair.gateway, "gateway");
    const fromWorker = await worker.link.openChannel({ signal: signal() });
    const fromGateway = await gateway.link.openChannel({ signal: signal() });
    const named = { worker: [] as string[], gateway: [] as string[] };
    worker.link.onData((id) => named.worker.push(id));
    gateway.link.onData((id) => named.gateway.push(id));
    await Promise.all([worker.link.write(fromWorker.id), gateway.link.write(fromGateway.id)]);
    await until(() => named.worker.length === 1 && named.gateway.length === 1);
    const atWorker = worker.link.acceptChannel(named.worker[0]!);
    const atGateway = gateway.link.acceptChannel(named.gateway[0]!);

    const [, , gotByWorker, gotByGateway] = await Promise.all([
      pump(fromWorker.writable, 4 * MiB),
      pump(fromGateway.writable, 4 * MiB),
      drain(atWorker.readable),
      drain(atGateway.readable),
    ]);

    const expected = { hash: patternHash(4 * MiB), length: 4 * MiB };
    expect(gotByWorker).toEqual(expected);
    expect(gotByGateway).toEqual(expected);
    expect([...worker.logger.problems(), ...gateway.logger.problems()]).toEqual([]);
  });

  it("closes the connection, with an error, when the server socket drops a message", async () => {
    const { worker, gateway } = await pairOf({ backpressureLimit: MiB });
    const errors: string[] = [];
    gateway.onError((error) => errors.push(error.message));
    let workerClosed = false;
    worker.onClose(() => (workerClosed = true));
    const chunk = new Uint8Array(64 * KiB);

    const writes = Array.from({ length: 512 }, () => gateway.writeBinary(chunk));
    await Promise.all(writes);

    expect(errors).toEqual(["websocket dropped a message: over backpressureLimit"]);
    expect(gateway.closed).toBe(true);
    await until(() => workerClosed);
  });

  it("connect rejects when nothing accepts the upgrade", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status: 403 }) });
    cleanups.push(() => server.stop(true));

    await expect(BunClientTransport.connect(`ws://127.0.0.1:${String(server.port)}`)).rejects.toThrow(
      "could not open the websocket",
    );
  });
});

describe("bun adapters: JSON ahead of bulk data on a slow network", () => {
  // The bound is in bytes, not milliseconds: what a JSON message waits behind is the channel data
  // handed to the transport that the peer has not received. The scheduler stops at 256 KiB unsent,
  // one 64 KiB message past which is the most it can add. Counting only the local buffer would leave
  // megabytes in the kernel's socket buffers instead.
  const BOUND = 256 * KiB + 64 * KiB;

  for (const sender of ["worker", "gateway"] as const) {
    it(`from the ${sender}: at most 320 KiB of channel data is ahead of each JSON message`, async () => {
      const pair = await pairOf({
        via: async (port) => {
          const proxy = await throttleProxy(port, 20);
          cleanups.push(() => proxy.close());
          return proxy.url;
        },
      });
      const receiver = sender === "worker" ? "gateway" : "worker";
      const from = new CountingTransport(pair[sender]);
      const to = new CountingTransport(pair[receiver]);
      const near = linkOver(from, sender);
      const far = linkOver(to, receiver);
      const total = 8 * MiB;

      const channel = await near.link.openChannel({ signal: signal() });
      const received: string[] = [];
      let receivedDuringTransfer = 0;
      far.link.onData((text) => {
        received.push(text);
        if (to.dataIn > 0 && to.dataIn < total) receivedDuringTransfer += 1;
      });
      await near.link.write(channel.id);
      await until(() => received.length === 1);
      const accepted = far.link.acceptChannel(received[0]!);

      const ahead: number[] = [];
      from.onText = () => ahead.push(from.dataOut - to.dataIn);
      let pings = 0;
      const timer = setInterval(() => void near.link.write(`{"ping":${String((pings += 1))}}`), 10);
      cleanups.push(() => clearInterval(timer));
      const [, got] = await Promise.all([pump(channel.writable, total), drain(accepted.readable)]);
      clearInterval(timer);

      expect(got).toEqual({ hash: patternHash(total), length: total });
      expect(Math.max(...ahead)).toBeLessThanOrEqual(BOUND);
      // The link really was loaded, and JSON went through while the bytes were still streaming.
      expect(Math.max(...ahead)).toBeGreaterThanOrEqual(128 * KiB);
      expect(receivedDuringTransfer).toBeGreaterThan(5);
    }, 30_000);
  }
});

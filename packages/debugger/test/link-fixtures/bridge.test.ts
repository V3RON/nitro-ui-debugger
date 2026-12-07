import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listen } from "../../../link/test/bun-pair.js";
import { CountingTransport } from "../../../link/test/counting-transport.js";
import { throttleProxy } from "../../../link/test/throttle-proxy.js";
import { createLink, type LinkChannel, type LinkConnection } from "../../../link/src/link/index.js";
import { drain, MiB, patternHash, pump, RecordingLogger, signal } from "../../../link/src/link/testing.js";
import { SystemClock } from "../../../link/src/ports/clock/index.js";

const KiB = 1024;
const packageDir = join(import.meta.dir, "../..");

let buildDir: string | undefined;
let binary = process.env.ND_BRIDGE_BIN;

beforeAll(async () => {
  if (binary) return;
  buildDir = mkdtempSync(join(tmpdir(), "nd-bridge-"));
  binary = join(buildDir, "bridge");
  const glob = new Bun.Glob("cpp/{core,link}/*.cpp");
  const sources = [
    ...glob.scanSync(packageDir),
    "cpp/session/BlobSinkWiring.cpp",
    "cpp/session/JsSession.cpp",
    "test/cpp/link/bridge/bridge_main.cpp",
  ];
  const build = Bun.spawn(
    [
      process.env.CXX ?? "clang++",
      ...["-std=c++20", "-Wall", "-Wextra", "-Werror", "-O1", "-pthread", "-Icpp", "-DNITRO_DEBUGGER_ENABLED=1"],
      ...sources,
      "-o",
      binary,
    ],
    { cwd: packageDir, stdout: "inherit", stderr: "inherit" },
  );
  expect(await build.exited).toBe(0);
}, 300_000);

afterAll(() => {
  if (buildDir) rmSync(buildDir, { recursive: true, force: true });
});

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Message {
  id?: number;
  method?: string;
  result?: any;
  error?: unknown;
  channels?: string[];
}

interface Device {
  link: LinkConnection;
  transport: CountingTransport;
  hello: Message;
  logger: RecordingLogger;
  request(method: string, params?: unknown, channels?: string[]): Promise<{ message: Message; channels: LinkChannel[] }>;
}

async function device(options: { throttle?: number; args?: string[] } = {}): Promise<Device> {
  const server = listen();
  cleanups.push(() => server.stop());
  let port = server.port;
  if (options.throttle !== undefined) {
    const proxy = await throttleProxy(server.port, options.throttle);
    cleanups.push(() => proxy.close());
    port = Number(new URL(proxy.url).port);
  }
  const child = Bun.spawn([binary!, String(port), ...(options.args ?? [])], { stdout: "inherit", stderr: "pipe" });
  const stderr = new Response(child.stderr).text();
  const raw = await server.accepted();
  const transport = new CountingTransport(raw);
  const logger = new RecordingLogger();
  const link = createLink(transport, { clock: new SystemClock(), end: "gateway", logger });
  const heartbeat = setInterval(() => raw.heartbeat(), 20);
  const waiting = new Map<number, (answer: { message: Message; channels: LinkChannel[] }) => void>();
  const hello = Promise.withResolvers<Message>();
  link.onData((text) => {
    const message = JSON.parse(text) as Message;
    if (message.method === "Device.hello") return hello.resolve(message);
    if (message.id === undefined) return;
    const channels = (message.channels ?? []).map((id) => link.acceptChannel(id));
    waiting.get(message.id)?.({ message, channels });
  });
  cleanups.push(async () => {
    clearInterval(heartbeat);
    await link.close();
    const code = await child.exited;
    const output = await stderr;
    if (code !== 0 || output !== "") throw new Error(`the bridge exited with ${String(code)}:\n${output}`);
  });
  let id = 0;
  return {
    link,
    transport,
    logger,
    hello: await hello.promise,
    request(method, params, channels) {
      id += 1;
      const answer = new Promise<{ message: Message; channels: LinkChannel[] }>((resolve) => waiting.set(id, resolve));
      void link.write(JSON.stringify({ id, method, params, channels }));
      return answer;
    },
  };
}

describe("C++ link ↔ TypeScript link over a WebSocket", () => {
  it("20 MiB from the device arrives intact", async () => {
    const hub = await device();
    expect(hub.hello.method).toBe("Device.hello");
    const total = 20 * MiB;

    const { message, channels } = await hub.request("Bridge.download", { size: total });
    expect(message.result).toEqual({ body: { channel: 0 } });
    const got = await drain(channels[0]!.readable);

    expect(got).toEqual({ hash: patternHash(total), length: total });
    expect(hub.logger.problems()).toEqual([]);
  }, 60_000);

  it("20 MiB to the device arrives intact, on a channel the hub opened", async () => {
    const hub = await device();
    const total = 20 * MiB;
    const channel = await hub.link.openChannel({ signal: signal() });

    const answer = hub.request("Bridge.upload", {}, [channel.id]);
    const sent = pump(channel.writable, total);
    const { message } = await answer;
    await sent;

    expect(message.result).toEqual({ length: total, intact: true });
    expect(await drain(channel.readable)).toMatchObject({ length: 0 });
    expect(hub.logger.problems()).toEqual([]);
  }, 60_000);
});

describe("blobs on one connection", () => {
  async function blobs(hub: Device, method: string, count: number, size: number) {
    for (let i = 0; i < count; i++) {
      const { message, channels } = await hub.request(method, { size });
      expect(message.error).toBeUndefined();
      expect(await drain(channels[0]!.readable)).toEqual({ hash: patternHash(size), length: size });
    }
  }

  it("100 from a native domain all arrive", async () => {
    const hub = await device();
    await blobs(hub, "Bridge.download", 100, 3000);
    expect(hub.logger.problems()).toEqual([]);
  }, 60_000);

  it("100 from JS sendBlob all arrive", async () => {
    const hub = await device();
    await blobs(hub, "BridgeJs.blob", 100, 3000);
    expect(hub.logger.problems()).toEqual([]);
  }, 60_000);

  it("a reply made after its blob has gone out still finds it", async () => {
    const hub = await device();
    for (const size of [0, 100, MiB]) await blobs(hub, "Bridge.later", 3, size);
    expect(hub.logger.problems()).toEqual([]);
  }, 60_000);
});

describe("JSON ahead of bulk data on a slow network (5 MB/s)", () => {
  const BOUND = 512 * KiB;
  const total = 12 * MiB;

  async function measure(args: string[]) {
    const hub = await device({ throttle: 5, args });
    const { channels } = await hub.request("Bridge.download", { size: total });
    const transfer = drain(channels[0]!.readable);
    let finished = false;
    void transfer.then(() => (finished = true));
    const between: number[] = [];
    const times: number[] = [];
    while (!finished) {
      const asked = hub.transport.dataIn;
      const start = performance.now();
      await hub.request("Bridge.echo", { n: between.length });
      if (hub.transport.dataIn < total) {
        between.push(hub.transport.dataIn - asked);
        times.push(performance.now() - start);
      }
      await Bun.sleep(10);
    }
    expect(await transfer).toEqual({ hash: patternHash(total), length: total });
    times.sort((a, b) => a - b);
    const worst = Math.max(...between);
    console.log(
      `${args.join(" ") || "acknowledged"}: ${String(between.length)} round trips during ${String(total / MiB)} MiB, ` +
        `worst ${String(Math.round(worst / KiB))} KiB ahead, ` +
        `p50 ${times[Math.floor(times.length / 2)]!.toFixed(1)} ms, p99 ${times[Math.floor(times.length * 0.99)]!.toFixed(1)} ms`,
    );
    return { worst, count: between.length };
  }

  it("at most 512 KiB of channel data is ahead of a reply", async () => {
    const { worst, count } = await measure([]);
    expect(worst).toBeLessThanOrEqual(BOUND);
    expect(worst).toBeGreaterThanOrEqual(128 * KiB);
    expect(count).toBeGreaterThan(5);
  }, 60_000);

  it("the bound catches a platform that only counts its local buffer", async () => {
    const { worst } = await measure(["--local-buffer-acks"]);
    expect(worst).toBeGreaterThan(BOUND);
  }, 60_000);
});

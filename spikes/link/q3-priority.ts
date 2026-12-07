// Q3: priority under load over one Bun server<->client link, two processes.
// Run: bun q3-priority.ts [down buffered|down ack|up ack|up none]   (default: all four)
//   down = the server (hub) streams 50 MB to the client (tool); the server pings. buffered|ack picks
//          the server adapter's backpressure mode (see adapters/bun-ws.ts).
//   up   = the client streams 50 MB to the server; the client pings. ack|none picks the client
//          adapter's backpressure mode (see adapters/bun-ws.ts).
// The pinging side sends {"ping":n} on the link's text lane every 10 ms; the peer echoes
// {"pong":n} on its text lane; RTT is measured by the pinger. 2 s idle, then the transfer.
// Env RATE_MBPS=<n> caps the receiver's read rate; PROXY_MBPS=<n> caps the network (TCP proxy).
import { bunPair, BunClientTransport, bunServerHandlers, type BunServerTransport, type ServerSocketData } from "./adapters/bun-ws.js";
import { emit, link, makeData, MiB, readAll, readJsonLines, sha256, stats, writeAll } from "./lib/common.js";
import type { LinkConnection } from "./extracted/src/link/index.js";

const TOTAL = 50 * 1000 * 1000; // 50 MB
const IDLE_MS = 2000;
// RATE_MBPS=20 makes the receiver read at most 20 MB/s (a slow tool), which keeps the transfer
// (and the queues) busy long enough to collect a few hundred pings under load.
const RATE = process.env.RATE_MBPS ? Number(process.env.RATE_MBPS) * 1e6 : undefined;
void bunPair;

function pinger(l: LinkConnection) {
  const sentAt = new Map<number, number>();
  const rtts: number[] = [];
  let phase: "idle" | "load" | "off" = "idle";
  const byPhase = { idle: [] as number[], load: [] as number[] };
  l.onData((text) => {
    const m = JSON.parse(text);
    if (typeof m.pong === "number") {
      const t = sentAt.get(m.pong);
      if (t !== undefined && phase !== "off") {
        const rtt = performance.now() - t;
        rtts.push(rtt);
        (m.phase === "idle" ? byPhase.idle : byPhase.load).push(rtt);
      }
    }
  });
  let n = 0;
  const timer = setInterval(() => {
    n++;
    sentAt.set(n, performance.now());
    void l.write(JSON.stringify({ ping: n, phase }));
  }, 10);
  return {
    setPhase(p: "idle" | "load" | "off") {
      phase = p;
      if (p === "off") clearInterval(timer);
    },
    byPhase,
  };
}

function echoer(l: LinkConnection, onOther: (m: any) => void) {
  l.onData((text) => {
    const m = JSON.parse(text);
    if (typeof m.ping === "number") void l.write(JSON.stringify({ pong: m.ping, phase: m.phase }));
    else onOther(m);
  });
}

async function streamAndPing(l: LinkConnection) {
  const data = makeData(TOTAL);
  const hash = sha256(data);
  const p = pinger(l);
  await Bun.sleep(IDLE_MS);
  const ch = await l.openChannel({ signal: new AbortController().signal });
  await l.write(JSON.stringify({ stream: ch.id, hash, total: TOTAL }));
  p.setPhase("load");
  const t0 = performance.now();
  const drained = readAll(ch.readable); // peer closes its direction right away
  await writeAll(ch.writable, data);
  return { p, t0, hash, drained };
}

async function receive(l: LinkConnection, m: { stream: string }) {
  const ch = l.acceptChannel(m.stream);
  void ch.writable.close();
  const t0 = performance.now();
  const got = await readAll(ch.readable, RATE === undefined ? {} : { bytesPerSecond: RATE });
  return { ...got, ms: performance.now() - t0 };
}

const [, , roleOrDir = "all", modeArg = "ack", urlArg] = Bun.argv;

if (roleOrDir === "--child") {
  // child = client (tool) process. argv: --child <dir> <mode> <url>
  const dir = modeArg; // reuse positional
  const mode = (Bun.argv[4] ?? "ack") as "ack" | "none";
  const url = Bun.argv[5]!;
  const conn = await BunClientTransport.connect(url, mode);
  const tool = link(conn, "worker", "tool");
  if (dir === "down") {
    echoer(tool.link, async (m) => {
      if (m.stream) {
        const r = await receive(tool.link, m);
        await tool.link.write(JSON.stringify({ done: true, ...r, ok: r.hash === m.hash && r.length === m.total }));
      }
    });
  } else {
    const { p, t0, hash } = await streamAndPing(tool.link);
    await new Promise<void>((resolve) => {
      tool.link.onData((text) => {
        const m = JSON.parse(text);
        if (m.done) {
          p.setPhase("off");
          emit({ result: { dir, mode, wallMs: performance.now() - t0, receiverMs: m.ms, ok: m.ok && m.hash === hash, length: m.length, idle: stats(p.byPhase.idle), load: stats(p.byPhase.load), probes: conn.probes, warnings: tool.logger.warnings.length } });
          resolve();
        }
      });
    });
  }
  // stay until the parent closes the socket
  conn.onClose(() => process.exit(0));
} else {
  const runs: [string, string][] =
    roleOrDir === "all" ? [["down", "buffered"], ["down", "ack"], ["up", "ack"], ["up", "none"]] : [[roleOrDir, modeArg]];
  for (const [dir, mode] of runs) {
    let accepted!: (c: BunServerTransport) => void;
    const got = new Promise<BunServerTransport>((r) => (accepted = r));
    const server = Bun.serve<ServerSocketData>({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, srv) => (srv.upgrade(req, { data: {} }) ? undefined : new Response("no", { status: 426 })),
      websocket: bunServerHandlers((c) => accepted(c), dir === "down" ? (mode as "buffered" | "ack") : "buffered"),
    });
    // PROXY_MBPS=<n>: put a bandwidth-capped TCP proxy (separate process) between the two ends.
    let port = server.port;
    let proxy: ReturnType<typeof Bun.spawn> | undefined;
    if (process.env.PROXY_MBPS) {
      proxy = Bun.spawn(["bun", new URL("./lib/throttle-proxy.ts", import.meta.url).pathname, String(server.port), process.env.PROXY_MBPS], { stdout: "pipe", stderr: "inherit" });
      port = await new Promise<number>((resolve) => void readJsonLines(proxy!.stdout as ReadableStream<Uint8Array>, (v) => resolve(v.port as number)));
    }
    const child = Bun.spawn(["bun", import.meta.path, "--child", dir, mode, `ws://127.0.0.1:${port}`], { stdout: "pipe", stderr: "inherit" });
    const conn = await got;
    const hub = link(conn, "gateway", "hub");
    let result: unknown;
    if (dir === "down") {
      let maxUnsent = 0;
      const sampler = setInterval(() => (maxUnsent = Math.max(maxUnsent, conn.unsentBytes)), 1);
      const { p, t0, hash } = await streamAndPing(hub.link);
      result = await new Promise((resolve) => {
        hub.link.onData((text) => {
          const m = JSON.parse(text);
          if (m.done) {
            p.setPhase("off");
            clearInterval(sampler);
            const wallMs = performance.now() - t0;
            resolve({ dir, rateMBps: RATE ? RATE / 1e6 : "unlimited", proxyMBps: process.env.PROXY_MBPS ?? "none", mode: `server ${mode}`, probes: conn.probes, wallMs: Math.round(wallMs), MBps: +(TOTAL / 1e6 / (wallMs / 1000)).toFixed(1), ok: m.ok && m.hash === hash, length: m.length, idle: stats(p.byPhase.idle), load: stats(p.byPhase.load), maxServerUnsentBytes: maxUnsent, drains: conn.drains, warnings: hub.logger.warnings.length });
          }
        });
      });
    } else {
      echoer(hub.link, async (m) => {
        if (m.stream) {
          const r = await receive(hub.link, m);
          await hub.link.write(JSON.stringify({ done: true, ...r, ok: r.hash === m.hash && r.length === m.total }));
        }
      });
      result = await new Promise((resolve) => {
        void readJsonLines(child.stdout, (v) => {
          if (v.result) {
            const r = v.result as any;
            resolve({ ...r, rateMBps: RATE ? RATE / 1e6 : "unlimited", proxyMBps: process.env.PROXY_MBPS ?? "none", mode: `client ${r.mode}`, wallMs: Math.round(r.wallMs), MBps: +(TOTAL / 1e6 / (r.wallMs / 1000)).toFixed(1), receiverMs: Math.round(r.receiverMs) });
          }
        });
      });
    }
    console.log(JSON.stringify(result));
    await hub.link.close();
    server.stop(true);
    await child.exited;
    proxy?.kill();
  }
}

// Q4: device (worker link) -> hub (two gateway links) -> tool (worker link), three processes.
// Run: bun q4-relay.ts                      (tool reads at 1 MB/s, hub server adapter in "ack" mode)
//      TOOL_MBPS=0 bun q4-relay.ts          (tool reads as fast as it can)
//      SERVER_MODE=buffered bun q4-relay.ts (hub adapter uses getBufferedAmount+drain)
//
// The device opens a channel and sends {"id":7,"result":{"snapshot":{"channel":0}},"channels":[id]}.
// The hub accepts the channel by id, opens a channel on the tool link, rewrites channels[] to the
// new id, forwards the JSON, and pipes both directions. The tool accepts synchronously inside its
// onData (so a late OPEN would throw). 20 MB flows device -> tool; hashes are compared.
import type { ServerWebSocket } from "bun";

import { BunClientTransport, bunServerHandlers, type BunServerTransport, type ServerSocketData } from "./adapters/bun-ws.js";
import type { UplinkTransportConnection } from "./extracted/src/ports/link/index.js";
import { emit, link, makeData, MiB, readAll, readJsonLines, sha256, writeAll } from "./lib/common.js";

const TOTAL = 20 * 1000 * 1000;
const role = Bun.argv[2];

/** Counts DATA payload bytes (envelope type 2) received and handed to the transport. */
class CountingTransport implements UplinkTransportConnection {
  dataIn = 0;
  dataOut = 0;
  constructor(readonly inner: UplinkTransportConnection) {}
  get closed() { return this.inner.closed; }
  get unsentBytes() { return this.inner.unsentBytes; }
  onData(l: (c: string) => void) { return this.inner.onData(l); }
  onClose(l: () => void) { return this.inner.onClose(l); }
  onError(l: (e: Error) => void) { return this.inner.onError(l); }
  onSent(l: () => void) { return this.inner.onSent(l); }
  onBinary(l: (b: Uint8Array) => void) {
    return this.inner.onBinary((b) => {
      if (b[0] === 2) this.dataIn += b.length - 5;
      l(b);
    });
  }
  write(c: string) { return this.inner.write(c); }
  writeBinary(b: Uint8Array) {
    if (b[0] === 2) this.dataOut += b.length - 5;
    return this.inner.writeBinary(b);
  }
  close() { return this.inner.close(); }
}

if (role === "device") {
  const conn = await BunClientTransport.connect(Bun.argv[3]!, "ack");
  const { link: dev, logger } = link(conn, "worker", "device");
  const data = makeData(TOTAL, 0x12345678);
  const ch = await dev.openChannel({ signal: new AbortController().signal });
  await dev.write(JSON.stringify({ id: 7, result: { snapshot: { channel: 0 } }, channels: [ch.id] }));
  const back = readAll(ch.readable);
  let last = 0;
  await writeAll(ch.writable, data, 64 * 1024, (written) => {
    const now = performance.now();
    if (now - last > 20) {
      last = now;
      emit({ progress: "device", written, t: Date.now() });
    }
  });
  emit({ progress: "device", written: TOTAL, t: Date.now() });
  await back;
  emit({ done: "device", hash: sha256(data), channelId: ch.id, warnings: logger.warnings });
  conn.onClose(() => process.exit(0));
} else if (role === "tool") {
  const conn = await BunClientTransport.connect(Bun.argv[3]!, "ack");
  const { link: tool, logger } = link(conn, "worker", "tool");
  const rate = Number(process.env.TOOL_MBPS ?? "1");
  tool.onData((text) => {
    const m = JSON.parse(text);
    let ch;
    try {
      ch = tool.acceptChannel(m.channels[0]); // synchronous, on the message that names it
      emit({ accepted: true, message: m });
    } catch (error) {
      emit({ accepted: false, error: String(error), message: m });
      return;
    }
    void ch.writable.close();
    let last = 0;
    void readAll(ch.readable, {
      ...(rate > 0 ? { bytesPerSecond: rate * 1e6 } : {}),
      onProgress: (read) => {
        const now = performance.now();
        if (now - last > 20) {
          last = now;
          emit({ progress: "tool", read, t: Date.now() });
        }
      },
    }).then((r) => emit({ done: "tool", ...r, warnings: logger.warnings }));
  });
  conn.onClose(() => process.exit(0));
} else {
  // ---- hub ----
  const mode = (process.env.SERVER_MODE ?? "ack") as "ack" | "buffered";
  const conns = new Map<string, (c: BunServerTransport) => void>();
  const waitFor = (r: string) => new Promise<BunServerTransport>((resolve) => conns.set(r, resolve));
  const toolConnP = waitFor("tool");
  const deviceConnP = waitFor("device");
  const server = Bun.serve<ServerSocketData>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const r = new URL(req.url).searchParams.get("role") ?? "";
      return srv.upgrade(req, { data: { role: r } }) ? undefined : new Response("no", { status: 426 });
    },
    websocket: bunServerHandlers((c, ws: ServerWebSocket<ServerSocketData>) => conns.get(ws.data.role ?? "")?.(c), mode),
  });
  const url = (r: string) => `ws://127.0.0.1:${server.port}/?role=${r}`;
  const children: Record<string, Record<string, any>[]> = { tool: [], device: [] };
  let deviceWritten = 0;
  let toolRead = 0;
  let maxInFlight = 0;
  const spawn = (r: "tool" | "device") => {
    const child = Bun.spawn(["bun", import.meta.path, r, url(r)], { stdout: "pipe", stderr: "inherit", env: process.env });
    void readJsonLines(child.stdout, (v) => {
      if (v.progress === "device") deviceWritten = v.written as number;
      else if (v.progress === "tool") toolRead = v.read as number;
      else children[r]!.push(v);
      maxInFlight = Math.max(maxInFlight, deviceWritten - toolRead);
    });
    return child;
  };
  const toolProc = spawn("tool");
  const toolConn = new CountingTransport(await toolConnP);
  const deviceProc = spawn("device");
  const deviceConn = new CountingTransport(await deviceConnP);
  const toolRaw = toolConn.inner as BunServerTransport;
  const deviceLink = link(deviceConn, "gateway", "hub/device");
  const toolLink = link(toolConn, "gateway", "hub/tool");

  const t0 = performance.now();
  const max = { heldInHubLinks: 0, toolUnsentBytes: 0, toolBufferedAmount: 0, rssGrowth: 0 };
  const rss0 = process.memoryUsage().rss;
  const sampler = setInterval(() => {
    max.heldInHubLinks = Math.max(max.heldInHubLinks, deviceConn.dataIn - toolConn.dataOut);
    max.toolUnsentBytes = Math.max(max.toolUnsentBytes, toolRaw.unsentBytes);
    max.toolBufferedAmount = Math.max(max.toolBufferedAmount, toolRaw.bufferedAmount);
    max.rssGrowth = Math.max(max.rssGrowth, process.memoryUsage().rss - rss0);
  }, 5);

  deviceLink.link.onData(async (text) => {
    const m = JSON.parse(text);
    const rewritten: string[] = [];
    for (const id of m.channels ?? []) {
      const inbound = deviceLink.link.acceptChannel(id); // synchronous: OPEN arrived before this text
      const outbound = await toolLink.link.openChannel({ signal: new AbortController().signal });
      rewritten.push(outbound.id);
      void inbound.readable.pipeTo(outbound.writable).catch((e) => console.error("pipe d->t", e));
      void outbound.readable.pipeTo(inbound.writable).catch((e) => console.error("pipe t->d", e));
    }
    await toolLink.link.write(JSON.stringify({ ...m, channels: rewritten }));
  });

  const until = async (cond: () => boolean) => {
    while (!cond()) await Bun.sleep(10);
  };
  await until(() => children.tool!.some((v) => v.done) && children.device!.some((v) => v.done));
  clearInterval(sampler);
  const ms = performance.now() - t0;
  const dev = children.device!.find((v) => v.done)!;
  const tl = children.tool!.find((v) => v.done)!;
  const acc = children.tool!.find((v) => "accepted" in v)!;
  const result = {
    serverMode: mode,
    toolReadMBps: Number(process.env.TOOL_MBPS ?? "1") || "unlimited",
    bytes: TOTAL,
    wallMs: Math.round(ms),
    MBps: +(TOTAL / 1e6 / (ms / 1000)).toFixed(2),
    integrityOk: tl.hash === dev.hash && tl.length === TOTAL,
    toolAcceptedSynchronouslyOnMessage: acc.accepted,
    forwardedMessage: acc.message,
    deviceChannelId: dev.channelId,
    idRewritten: acc.message.channels[0] !== dev.channelId,
    maxHubHeldBytes_deviceDataInMinusToolDataOut: max.heldInHubLinks,
    maxHubToolUnsentBytes: max.toolUnsentBytes,
    maxHubToolGetBufferedAmount: max.toolBufferedAmount,
    maxHubRssGrowthMiB: +(max.rssGrowth / MiB).toFixed(1),
    maxEndToEndInFlight_deviceWrittenMinusToolRead: maxInFlight,
    warnings: [...deviceLink.logger.warnings, ...toolLink.logger.warnings, ...dev.warnings, ...tl.warnings],
  };
  console.log(JSON.stringify(result, null, 1));
  await deviceLink.link.close();
  await toolLink.link.close();
  server.stop(true);
  await Promise.all([toolProc.exited, deviceProc.exited]);
}

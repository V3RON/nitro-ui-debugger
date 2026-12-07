// Q2: the Bun adapters carry text and binary both ways, raw and under the link, and report
// unsentBytes / onSent. Run: bun q2-transport.ts
import { bunPair } from "./adapters/bun-ws.js";
import { link, makeData, MiB, readAll, sha256, writeAll } from "./lib/common.js";

const results: Record<string, unknown> = {};
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
}
const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await Bun.sleep(1);
  }
  return true;
};

// 1. raw transport, both directions, text + binary (no link yet)
{
  const pair = await bunPair("ack");
  const atServer: (string | number)[] = [];
  const atClient: (string | number)[] = [];
  pair.gateway.onData((t) => atServer.push(t));
  pair.gateway.onBinary((b) => atServer.push(b.length));
  pair.client.onData((t) => atClient.push(t));
  pair.client.onBinary((b) => atClient.push(b.length));
  await pair.client.write("tool→hub text é");
  await pair.client.writeBinary(new Uint8Array(70_000));
  await pair.gateway.write("hub→tool text ü");
  await pair.gateway.writeBinary(new Uint8Array(5));
  await until(() => atServer.length === 2 && atClient.length === 2);
  check("raw text+binary tool→hub", JSON.stringify(atServer) === JSON.stringify(["tool→hub text é", 70000]), atServer);
  check("raw text+binary hub→tool", JSON.stringify(atClient) === JSON.stringify(["hub→tool text ü", 5]), atClient);

  // 2. server-side unsentBytes/onSent: an 8 MiB burst of raw binary from the server
  let sentEvents = 0;
  pair.gateway.onSent(() => sentEvents++);
  let maxUnsent = 0;
  const writes: Promise<void>[] = [];
  const chunk = new Uint8Array(64 * 1024);
  for (let i = 0; i < 128; i++) {
    writes.push(pair.gateway.writeBinary(chunk));
    maxUnsent = Math.max(maxUnsent, pair.gateway.unsentBytes);
  }
  await Promise.all(writes);
  await until(() => pair.gateway.unsentBytes === 0);
  results.server = { burst: "8 MiB", maxUnsentBytes: maxUnsent, drainEvents: pair.gateway.drains, onSentEvents: sentEvents, unsentAfter: pair.gateway.unsentBytes };
  check("server getBufferedAmount rises under a burst and drain brings it back to 0", maxUnsent > 0 && pair.gateway.unsentBytes === 0 && sentEvents > 0, results.server);

  // 3. client-side ack mode: the same burst from the client
  let cSent = 0;
  pair.client.onSent(() => cSent++);
  let cMax = 0;
  const cWrites: Promise<void>[] = [];
  for (let i = 0; i < 128; i++) {
    cWrites.push(pair.client.writeBinary(chunk));
    cMax = Math.max(cMax, pair.client.unsentBytes);
  }
  await Promise.all(cWrites);
  results.client = { burst: "8 MiB", maxUnsentBytes: cMax, pingProbes: pair.client.probes, onSentEvents: cSent, unsentAfter: pair.client.unsentBytes };
  check("client ack-mode unsentBytes rises and returns to 0 via ping/pong", cMax > 0 && pair.client.unsentBytes === 0 && cSent > 0, results.client);
  await pair.close();
}

// 4. links over the adapters: text + a 4 MiB channel each way at once
{
  const pair = await bunPair("ack");
  const hub = link(pair.gateway, "gateway", "hub");
  const tool = link(pair.client, "worker", "tool");
  const hubText: string[] = [];
  const toolText: string[] = [];
  hub.link.onData((t) => hubText.push(t));
  tool.link.onData((t) => toolText.push(t));
  await tool.link.write('{"hello":"from tool"}');
  await hub.link.write('{"hello":"from hub"}');
  const data = makeData(4 * MiB);
  const expected = sha256(data);

  const hubCh = await hub.link.openChannel({ signal: new AbortController().signal });
  const toolCh = await tool.link.openChannel({ signal: new AbortController().signal });
  // tell the peer the ids on the text lane; the peer accepts on receipt (OPEN-before-reference)
  await hub.link.write(JSON.stringify({ channels: [hubCh.id] }));
  await tool.link.write(JSON.stringify({ channels: [toolCh.id] }));
  await until(() => hubText.length === 2 && toolText.length === 2);
  const toolAccepted = tool.link.acceptChannel(JSON.parse(toolText[1]!).channels[0]);
  const hubAccepted = hub.link.acceptChannel(JSON.parse(hubText[1]!).channels[0]);
  const t0 = performance.now();
  const [, , atTool, atHub] = await Promise.all([
    writeAll(hubCh.writable, data),
    writeAll(toolCh.writable, data),
    readAll(toolAccepted.readable),
    readAll(hubAccepted.readable),
    readAll(hubCh.readable), // the opener's readable ends when the acceptor closes nothing; drain it
    readAll(toolCh.readable),
    (async () => {
      // close the acceptors' writable so both channels fully end
      await toolAccepted.writable.close();
      await hubAccepted.writable.close();
    })(),
  ]);
  const ms = performance.now() - t0;
  check("link text both ways", hubText[0] === '{"hello":"from tool"}' && toolText[0] === '{"hello":"from hub"}');
  check("4 MiB hub→tool channel intact", atTool.hash === expected && atTool.length === data.length, { ms: Math.round(ms) });
  check("4 MiB tool→hub channel intact", atHub.hash === expected && atHub.length === data.length);
  check("no link warnings", hub.logger.warnings.length + tool.logger.warnings.length === 0, [...hub.logger.warnings, ...tool.logger.warnings]);
  await pair.close();
}

console.log(JSON.stringify(results));
console.log(failures === 0 ? "Q2: ALL PASS" : `Q2: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);

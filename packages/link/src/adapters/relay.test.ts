// A channel relayed through a middle hop, the way the hub does it (SPEC §5.5):
// device (dials) → hub (accepts both) ← tool (dials).
import { describe, expect, it } from "bun:test";

import { listen } from "../../test/bun-pair.js";
import { CountingTransport } from "../../test/counting-transport.js";
import { CHANNEL_WINDOW, MAX_DATA_BYTES } from "../link/envelope.js";
import { createLink, type LinkChannel } from "../link/index.js";
import { drain, MiB, patternHash, pump, RecordingLogger, signal } from "../link/testing.js";
import { SystemClock } from "../ports/clock/index.js";
import type { UplinkTransportConnection } from "../ports/link/index.js";
import { BunClientTransport } from "./bun-ws.js";

function linkOver(transport: UplinkTransportConnection, end: "worker" | "gateway") {
  const logger = new RecordingLogger();
  const link = createLink(transport, { clock: new SystemClock(), end, logger });
  return { link, logger };
}

describe("relay through a hub", () => {
  it("20 MiB arrives intact, and a tool that is not reading leaves the hub holding at most one window", async () => {
    const total = 20 * MiB;
    const server = listen();
    const device = linkOver(await BunClientTransport.connect(server.url), "worker");
    const fromDevice = new CountingTransport(await server.accepted());
    const hubDevice = linkOver(fromDevice, "gateway");
    const tool = linkOver(await BunClientTransport.connect(server.url), "worker");
    const toTool = new CountingTransport(await server.accepted());
    const hubTool = linkOver(toTool, "gateway");

    let maxHeld = 0;
    const measure = () => (maxHeld = Math.max(maxHeld, fromDevice.dataIn - toTool.dataOut));
    fromDevice.onTraffic = measure;
    toTool.onTraffic = measure;

    const pipes: Promise<unknown>[] = [];
    hubDevice.link.onData(async (text) => {
      const message = JSON.parse(text) as { channels: string[] };
      // synchronous: the OPEN is here before the text that names it
      const inbound = hubDevice.link.acceptChannel(message.channels[0]!);
      const outbound = await hubTool.link.openChannel({ signal: signal() });
      pipes.push(inbound.readable.pipeTo(outbound.writable), outbound.readable.pipeTo(inbound.writable));
      await hubTool.link.write(JSON.stringify({ ...message, channels: [outbound.id] }));
    });

    const arrived = new Promise<{ id: string; channel: LinkChannel }>((resolve, reject) => {
      tool.link.onData((text) => {
        const id = (JSON.parse(text) as { channels: string[] }).channels[0]!;
        try {
          resolve({ id, channel: tool.link.acceptChannel(id) });
        } catch (error) {
          reject(error);
        }
      });
    });

    const sending = await device.link.openChannel({ signal: signal() });
    await device.link.write(JSON.stringify({ id: 7, result: { snapshot: { channel: 0 } }, channels: [sending.id] }));
    const sent = pump(sending.writable, total);
    const { id, channel } = await arrived;
    expect(id).not.toBe(sending.id);

    // The tool reads nothing: the device must stop after the tool's window and the hub's.
    const deadline = Date.now() + 10_000;
    while (fromDevice.dataIn < 2 * CHANNEL_WINDOW) {
      if (Date.now() > deadline) throw new Error("the transfer never filled both windows");
      await Bun.sleep(5);
    }
    await Bun.sleep(100);
    expect(fromDevice.dataIn).toBeLessThanOrEqual(2 * (CHANNEL_WINDOW + MAX_DATA_BYTES));

    await channel.writable.close();
    const [, got] = await Promise.all([sent, drain(channel.readable), drain(sending.readable)]);
    await Promise.all(pipes);

    expect(got).toEqual({ hash: patternHash(total), length: total });
    expect(maxHeld).toBeGreaterThanOrEqual(CHANNEL_WINDOW - MAX_DATA_BYTES);
    expect(maxHeld).toBeLessThanOrEqual(CHANNEL_WINDOW + MAX_DATA_BYTES);
    expect(
      [device, hubDevice, hubTool, tool].flatMap((end) => end.logger.problems()),
    ).toEqual([]);

    await device.link.close();
    await tool.link.close();
    server.stop();
  }, 60_000);
});

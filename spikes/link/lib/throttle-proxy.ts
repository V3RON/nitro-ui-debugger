// A TCP proxy that caps each direction at <MBps>, to stand in for a slow network between the
// two WebSocket ends (on loopback the socket is never the bottleneck, so a scheduler is never
// tested). Run: bun lib/throttle-proxy.ts <targetPort> <MBps>; prints {"port":n} on stdout.
import net from "node:net";

const [targetPort, mbps] = [Number(Bun.argv[2]), Number(Bun.argv[3])];
const bytesPerMs = (mbps * 1e6) / 1000;

function throttle(from: net.Socket, to: net.Socket) {
  let budgetAt = performance.now();
  from.on("data", (chunk: Buffer) => {
    const ok = to.write(chunk);
    // the time this chunk occupies the "wire"
    budgetAt = Math.max(budgetAt, performance.now()) + chunk.length / bytesPerMs;
    const wait = budgetAt - performance.now();
    if (wait > 0.5 || !ok) {
      from.pause();
      const resume = () => setTimeout(() => from.resume(), Math.max(0, budgetAt - performance.now()));
      if (ok) resume();
      else to.once("drain", resume);
    }
  });
  from.on("end", () => to.end());
  from.on("error", () => to.destroy());
}

const server = net.createServer((client) => {
  client.setNoDelay(true);
  const upstream = net.connect(targetPort, "127.0.0.1");
  upstream.setNoDelay(true);
  throttle(client, upstream);
  throttle(upstream, client);
  client.on("close", () => upstream.destroy());
  upstream.on("close", () => client.destroy());
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(`${JSON.stringify({ port: (server.address() as net.AddressInfo).port })}\n`);
});

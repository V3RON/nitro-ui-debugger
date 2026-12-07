// A TCP proxy that caps each direction, to stand in for a slow network. On loopback the socket is
// never the bottleneck, so bulk data never queues in front of anything.
import net from "node:net";

function throttle(from: net.Socket, to: net.Socket, bytesPerMs: number): void {
  let freeAt = performance.now();
  from.on("data", (chunk: Buffer) => {
    const ok = to.write(chunk);
    freeAt = Math.max(freeAt, performance.now()) + chunk.length / bytesPerMs;
    if (freeAt - performance.now() <= 0.5 && ok) return;
    from.pause();
    const resume = () => setTimeout(() => from.resume(), Math.max(0, freeAt - performance.now()));
    if (ok) resume();
    else to.once("drain", resume);
  });
  from.on("end", () => to.end());
  from.on("error", () => to.destroy());
}

export async function throttleProxy(targetPort: number, megabytesPerSecond: number) {
  const sockets = new Set<net.Socket>();
  const bytesPerMs = megabytesPerSecond * 1000;
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, "127.0.0.1");
    for (const socket of [client, upstream]) {
      socket.setNoDelay(true);
      sockets.add(socket);
    }
    throttle(client, upstream, bytesPerMs);
    throttle(upstream, client, bytesPerMs);
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `ws://127.0.0.1:${String((server.address() as net.AddressInfo).port)}`,
    close(): void {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

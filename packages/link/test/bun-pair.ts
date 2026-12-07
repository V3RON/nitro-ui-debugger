// A real WebSocket connection between the two Bun adapters, for tests.
import { BunClientTransport, BunServerTransport, bunWebSocketHandlers } from "../src/adapters/bun-ws.js";

/** a server on a free port; `accepted()` resolves the next connection it takes */
export function listen(options: { backpressureLimit?: number } = {}) {
  const queue: BunServerTransport[] = [];
  const waiting: ((connection: BunServerTransport) => void)[] = [];
  const server = Bun.serve<undefined>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request, srv) {
      return srv.upgrade(request, { data: undefined }) ? undefined : new Response(null, { status: 426 });
    },
    websocket: {
      ...options,
      ...bunWebSocketHandlers<undefined>((connection) => {
        const take = waiting.shift();
        if (take) take(connection);
        else queue.push(connection);
      }),
    },
  });
  return {
    port: server.port as number,
    url: `ws://127.0.0.1:${String(server.port)}`,
    accepted(): Promise<BunServerTransport> {
      const connection = queue.shift();
      if (connection) return Promise.resolve(connection);
      return new Promise((resolve) => waiting.push(resolve));
    },
    stop: () => void server.stop(true),
  };
}

/** worker = the dialing end, gateway = the accepting end */
export async function bunPair(options: { backpressureLimit?: number; via?: (port: number) => Promise<string> } = {}) {
  const server = listen(options);
  const url = options.via ? await options.via(server.port) : server.url;
  const worker = await BunClientTransport.connect(url);
  const gateway = await server.accepted();
  return {
    worker,
    gateway,
    async close(): Promise<void> {
      await worker.close();
      await gateway.close();
      server.stop();
    },
  };
}

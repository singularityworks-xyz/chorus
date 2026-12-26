import { expect, test } from "bun:test";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { OpenCodeAdapter } from "../../index";

test("shared event subscription waits for SSE connection before commands emit events", async () => {
  const requested = Promise.withResolvers<string | undefined>();
  const connect = Promise.withResolvers<void>();
  const eventReceived = Promise.withResolvers<string>();
  let stream: ServerResponse | undefined;
  const server = createServer(async (request, response) => {
    requested.resolve(request.headers.authorization);
    await connect.promise;
    stream = response;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Expected a fixture HTTP port");
  }
  const adapter = OpenCodeAdapter.from({
    auth: { username: "test", password: "fixture" },
    baseUrl: `http://127.0.0.1:${address.port}`,
  });

  try {
    const observed = { first: false, concurrent: false };
    const first = adapter.events
      .subscribe((event) => eventReceived.resolve(event.type))
      .then(() => {
        observed.first = true;
      });
    const concurrent = adapter.events
      .subscribe(() => undefined)
      .then(() => {
        observed.concurrent = true;
      });
    const auth = await requested.promise;
    expect(auth).toBe(
      `Basic ${Buffer.from("test:fixture").toString("base64")}`
    );
    expect(observed).toEqual({ first: false, concurrent: false });
    connect.resolve();
    await Promise.all([first, concurrent]);
    stream?.write(
      'data: {"id":"first","type":"server.connected","properties":{}}\n\n'
    );
    await expect(eventReceived.promise).resolves.toBe("server.connected");
  } finally {
    connect.resolve();
    adapter.events.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

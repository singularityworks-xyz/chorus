import { issueSessionCookie } from "../../src/auth/session";
import { SessionRegistry } from "../../src/auth/session-registry";
import { WorkspaceStore } from "../../src/workspace/store";
import { createWsHandler } from "../../src/ws/handler";
import { WorkspaceHub } from "../../src/ws/hub";
import { Mirror } from "./client";
import type { Latencies } from "./metrics";

export async function startHost(
  directory: string,
  delivery: Latencies,
  replay: Latencies,
  control?: { localDelivery: Latencies; remoteClients: 0 | 2 }
) {
  const store = new WorkspaceStore(directory);
  const token = crypto.randomUUID();
  const sessionRegistry = new SessionRegistry(store.meta, token);
  const hub = new WorkspaceHub(store, {
    isDeviceAllowed: (id) => sessionRegistry.deviceAllowed(id),
  });
  const app = createWsHandler({
    sessionRegistry,
    hub,
    token,
    ticketOptions: { store: store.meta, now: Date.now },
  });
  const clients: Mirror[] = [];
  async function close() {
    for (const client of clients) {
      client.disconnect();
    }
    hub.close();
    if (app.server) {
      await app.stop(true);
    }
    await store.close();
  }
  try {
    await store.load();
    const seed = await store.applyMutation({
      baseRevision: null,
      clientId: "remote-soak",
      mutationId: "seed",
      type: "board.create",
      payload: {
        seed: {
          repo: { directory, sandboxes: [], worktree: directory },
          title: "Soak board",
        },
      },
    });
    const event = seed?.events[0];
    if (event?.type !== "board.created") {
      throw new Error("seed failed");
    }
    const boardId = event.board.boardId;
    store.onCommit((commit) => hub.publish(commit));
    app.listen({ hostname: "127.0.0.1", port: 0 });
    const url = `ws://127.0.0.1:${app.server?.port}/ws`;
    const remoteClients = control?.remoteClients ?? 2;
    const connections = control ? remoteClients + 1 : remoteClients;
    for (let i = 0; i < connections; i++) {
      const local = control !== undefined && i === 0;
      const session = await issueSessionCookie({
        registry: sessionRegistry,
        token,
      });
      clients.push(
        new Mirror({
          url,
          workspaceId: store.workspaceId,
          cookie: session.cookie,
          local,
          delivery: local ? control.localDelivery : delivery,
          replay,
        })
      );
    }
    await Promise.all(clients.map((client) => client.connect()));
    let count = 0;
    async function move() {
      count++;
      const commit = await store.applyMutation({
        baseRevision: null,
        clientId: "remote-soak",
        mutationId: `move-${count}`,
        type: "board.move",
        payload: { boardId, position: { x: count, y: count } },
      });
      if (commit?.events[0]?.type !== "board.moved") {
        throw new Error("missing board move");
      }
    }
    function matches() {
      const board = store.getBoard(boardId);
      if (!board) {
        throw new Error("missing board");
      }
      return clients.filter((client) => client.matches(board, store.headSeq()))
        .length;
    }
    return { clients, close, hub, move, matches };
  } catch (error) {
    await close();
    throw error;
  }
}

export type Host = Awaited<ReturnType<typeof startHost>>;

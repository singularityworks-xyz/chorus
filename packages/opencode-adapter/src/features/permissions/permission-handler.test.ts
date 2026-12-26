import { expect, test } from "bun:test";
import { createClient } from "../client/client";
import { PermissionHandler } from "./permission-handler";

test("unavailable permission state is not an empty list during recovery", async () => {
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ error: "unavailable" }, { status: 503 }),
  });
  const { client } = createClient({ baseUrl: server.url.origin });
  await expect(new PermissionHandler(client).list()).rejects.toThrow(
    "OpenCode permission.list"
  );
});

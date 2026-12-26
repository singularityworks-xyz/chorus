import { expect, test } from "bun:test";
import { OpenCodeProcessManager } from "./manager";

test("shutdown reaps an owned engine that ignores termination", async () => {
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const port = listener.port;
  listener.stop(true);
  let child: ReturnType<typeof Bun.spawn> | undefined;
  const manager = new OpenCodeProcessManager({
    directory: process.cwd(),
    expectedVersion: "1.19.0",
    port,
    shutdownGraceMs: 100,
    spawnEngine: (port, hostname) => {
      const fixture = `
        process.on("SIGTERM", () => {});
        Bun.serve({
          hostname: ${JSON.stringify(hostname)},
          port: ${String(port)},
          fetch: () => Response.json({ healthy: true, version: "1.19.0" }),
        });
      `;
      child = Bun.spawn([process.execPath, "-e", fixture], {
        stderr: "pipe",
        stdout: "pipe",
      });
      return child;
    },
  });
  try {
    await manager.start();
    expect(
      await Promise.race([
        manager.stop().then(() => "stopped"),
        Bun.sleep(1500).then(() => "hung"),
      ])
    ).toBe("stopped");
    expect(child?.signalCode).toBe("SIGKILL");
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      process.kill(child.pid, "SIGKILL");
      await child.exited;
    }
  }
});

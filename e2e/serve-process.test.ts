import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPid, recordPid, stop } from "./serve-process";

test("waits for fixture shutdown after its port closes before reusing the workspace", async () => {
  const directory = mkdtempSync(join(tmpdir(), "chorus-stop-"));
  const pidFile = join(directory, "serve.pid");
  const child = spawn(
    process.execPath,
    [
      "-e",
      `
    const server = Bun.serve({port:0, hostname:"127.0.0.1", fetch: () => new Response("ok")});
    process.once("SIGTERM", () => {
      server.stop(true);
      setTimeout(() => process.exit(0), 300);
    });
    console.log(server.port);
  `,
    ],
    { stdio: ["ignore", "pipe", "inherit"] }
  );
  const closed = once(child, "close");
  try {
    const [port] = await once(child.stdout, "data");
    if (!child.pid) {
      throw new Error("Fixture did not start");
    }
    recordPid(pidFile, child.pid);
    await stop(Number(port), pidFile);
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(readPid(pidFile)).toBeNull();
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
    await closed;
    rmSync(directory, { recursive: true, force: true });
  }
});

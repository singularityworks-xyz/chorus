import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = import.meta.dirname;
const data = join(homedir(), "Library", "Application Support", "Chorus");
const loopback = "127.0.0.1";
const children = new Set();
const env = {
  ...process.env,
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
  XDG_CONFIG_HOME: join(data, "config"),
  XDG_DATA_HOME: join(data, "data"),
  XDG_CACHE_HOME: join(data, "cache"),
  XDG_STATE_HOME: join(data, "state"),
};
let stopping = false;

function stop(code) {
  if (stopping) {
    return;
  }
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    child.kill("SIGTERM");
  }
  setTimeout(() => {
    for (const child of children) {
      child.kill("SIGKILL");
    }
  }, 12_000).unref();
}

function start(binary, script, options) {
  const child = spawn(join(root, "bin", binary), [join(root, script)], {
    cwd: root,
    env: { ...env, ...options },
    stdio: "inherit",
  });
  children.add(child);
  child.on("error", () => stop(1));
  child.once("close", () => {
    children.delete(child);
    stop(1);
  });
}

async function requireFreePort(port) {
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", () =>
      reject(
        new Error(
          `Chorus needs loopback port ${port}. Close the existing service first.`
        )
      )
    );
    probe.listen(port, loopback, () => probe.close(resolve));
  });
}

async function ready(url) {
  for (let attempt = 0; attempt < 60 && !stopping; attempt++) {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(500),
      redirect: "manual",
    }).catch(() => null);
    await response?.body?.cancel();
    if (response && response.status < 400) {
      return;
    }
    await delay(250);
  }
  if (!stopping) {
    throw new Error("Chorus startup timed out.");
  }
}

async function run() {
  if (process.getuid?.() === 0) {
    throw new Error("Run Chorus as your own user.");
  }
  for (const port of [2000, 2001, 3000]) {
    await requireFreePort(port);
  }
  if (stopping) {
    return;
  }
  mkdirSync(data, { recursive: true, mode: 0o700 });
  start("bun", "serve/index.mjs", {
    PORT: "2000",
    CHORUS_BIND_ADDRESS: loopback,
    CHORUS_LOCAL_ENTRY_ENABLED: "true",
    CHORUS_RELAY_INSTALLATION: join(root, "installation.json"),
    DATA_DIR: data,
    OPENCODE_DIRECTORY: data,
    OPENCODE_PER_WORKTREE: "true",
    CORS_ALLOWED_ORIGINS: "http://127.0.0.1:3000,http://localhost:3000",
  });
  await ready("http://127.0.0.1:2000/health");
  if (stopping) {
    return;
  }
  start("node", "web/apps/web/server.js", {
    HOSTNAME: loopback,
    PORT: "3000",
    CHORUS_SERVE_URL: "http://127.0.0.1:2000",
  });
  await ready("http://127.0.0.1:3000/");
  if (!stopping) {
    process.stdout.write(
      "Open http://127.0.0.1:3000 in your browser. Press Control-C to stop Chorus.\n"
    );
  }
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => stop(0));
}
run().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  stop(1);
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  REMOTE_INGRESS_HEADER,
  type RemoteIngressProvider,
} from "@chorus/contracts";
import { verifyRequestCredential } from "../../auth/guard";
import { issueSessionCookie, SECURE_SESSION_COOKIE } from "../../auth/session";
import { SessionRegistry } from "../../auth/session-registry";
import { WorkspaceStore } from "../../workspace/store";
import { createHostProxyConfig } from "../host-proxy-config";

const loopback = "127.0.0.1";
const issuer = /tls \{\s+issuer acme \{\s+disable_tlsalpn_challenge\s+\}\s+\}/;

function reserve() {
  return Bun.serve({
    hostname: loopback,
    port: 0,
    fetch: () => new Response(null),
  });
}

async function waitReady(
  child: Bun.Subprocess,
  url: string,
  init: BunFetchRequestInit = {}
) {
  for (let i = 0; i < 150; i++) {
    assert.equal(
      child.exitCode,
      null,
      "gateway fixture process exited during startup"
    );
    try {
      const result = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(1000),
      });
      await result.body?.cancel();
      if (result.ok) {
        return;
      }
    } catch {
      // Startup races the first loopback connection.
    }
    await Bun.sleep(100);
  }
  throw new Error(`Did not receive a healthy response from ${url}`);
}

function startBackend(
  store: WorkspaceStore,
  registry: SessionRegistry,
  token: string
) {
  return Bun.serve({
    hostname: loopback,
    port: 0,
    async fetch(request, server) {
      const path = new URL(request.url).pathname;
      const session = await verifyRequestCredential(request, {
        token,
        requireDevice: true,
        sessionRegistry: registry,
        ticketOptions: { store: store.meta },
      });
      if (!session.ok) {
        return new Response(null, { status: 401 });
      }
      if (path === "/ws" && server.upgrade(request)) {
        return;
      }
      if (path === "/auth/device" && request.method === "POST") {
        server.publish("events", "device.updated");
      }
      return Response.json(
        {
          ingress: request.headers.get(REMOTE_INGRESS_HEADER),
          host: request.headers.get("x-forwarded-host"),
          protocol: request.headers.get("x-forwarded-proto"),
          path,
        },
        { headers: { "cache-control": "public, max-age=60" } }
      );
    },
    websocket: {
      open(socket) {
        socket.subscribe("events");
      },
      message() {
        /* Events flow from HTTP commands to subscribers. */
      },
    },
  });
}

export interface Gateway {
  address: string;
  direct: string;
  headers: { cookie: string; host: string; origin: string };
  hostId: string;
  tls?: { ca: string; serverName: string };
}

export async function withGateway(
  caddy: string,
  provider: RemoteIngressProvider,
  check: (gateway: Gateway) => Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), "chorus-gateway-"));
  const store = new WorkspaceStore(root);
  try {
    const token = crypto.randomUUID();
    const registry = new SessionRegistry(store.meta, token);
    const session = await issueSessionCookie({ token, registry });
    const cookie = `${SECURE_SESSION_COOKIE}=${session.cookie}`;
    const hostname = `${provider}.hosts.example.test`;
    const hostId = crypto.randomUUID();
    const headers = { host: hostname, origin: `https://${hostname}`, cookie };
    using backend = startBackend(store, registry, token);
    using web = reserve();
    using http = reserve();
    using https = reserve();
    assert(backend.port && web.port && http.port && https.port);
    const options = {
      hostId,
      hostname,
      accountOrigin: "https://accounts.example.test",
      ingressProvider: provider,
      servePort: backend.port,
      webPort: web.port,
      acmePort: http.port,
      httpsPort: https.port,
    };
    const config = createHostProxyConfig(options);
    const file = join(root, "Caddyfile");
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      XDG_DATA_HOME: root,
      XDG_CONFIG_HOME: root,
    };
    await writeFile(file, config);
    execFileSync(
      caddy,
      ["adapt", "--validate", "--config", file, "--adapter", "caddyfile"],
      { env, cwd: root, timeout: 10_000 }
    );
    let tls: Gateway["tls"];
    if (provider === "frp") {
      // Test the same TLS listener without contacting an ACME issuer or installing a trust root.
      assert.match(config, issuer);
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:prime256v1",
          "-nodes",
          "-days",
          "1",
          "-subj",
          `/CN=${hostname}`,
          "-addext",
          `subjectAltName=DNS:${hostname}`,
          "-keyout",
          "key.pem",
          "-out",
          "cert.pem",
        ],
        { cwd: root, timeout: 10_000 }
      );
      await writeFile(file, config.replace(issuer, "tls cert.pem key.pem"));
      tls = {
        ca: await readFile(join(root, "cert.pem"), "utf8"),
        serverName: hostname,
      };
    }
    const webRoot = resolve(
      import.meta.dir,
      "../../../../../apps/web/.next/standalone/apps/web"
    );
    const direct = backend.url.origin;
    await web.stop(true);
    await using next = Bun.spawn(["node", "server.js"], {
      cwd: webRoot,
      env: {
        ...env,
        HOSTNAME: loopback,
        PORT: String(options.webPort),
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        CHORUS_SERVE_URL: direct,
      },
      stdout: "ignore",
      stderr: "inherit",
    });
    await waitReady(next, `http://${loopback}:${options.webPort}/login`);
    await http.stop(true);
    await https.stop(true);
    await using proxy = Bun.spawn(
      [caddy, "run", "--config", file, "--adapter", "caddyfile"],
      { cwd: root, env, stdout: "ignore", stderr: "inherit" }
    );
    const address = tls
      ? `https://${loopback}:${options.httpsPort}`
      : `http://${loopback}:${options.acmePort}`;
    await waitReady(proxy, `${address}/auth/relay-probe`, { headers, tls });
    await check({ address, headers, tls, hostId, direct });
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
}

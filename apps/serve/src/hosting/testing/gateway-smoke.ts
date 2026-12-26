import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { REMOTE_INGRESS_HEADER } from "@chorus/contracts";
import { type Gateway, withGateway } from "./gateway-fixture";

const upgradeRejected = /Upgrade rejected/;
const caddy = process.argv[2];
assert(
  caddy && isAbsolute(caddy),
  "Pass the absolute path to a verified Caddy 2.11.7 binary"
);
assert.equal(
  execFileSync(caddy, ["version"], { encoding: "utf8" }).split(" ")[0],
  "v2.11.7"
);

function request(
  gateway: Gateway,
  path: string,
  method = "GET",
  override: Record<string, string> = {}
) {
  return fetch(gateway.address + path, {
    headers: { ...gateway.headers, ...override },
    method,
    redirect: "manual",
    tls: gateway.tls,
    signal: AbortSignal.timeout(5000),
  });
}

async function expectStatus(
  gateway: Gateway,
  path: string,
  status: number,
  method = "GET",
  override?: Record<string, string>
) {
  const response = await request(gateway, path, method, override);
  await response.arrayBuffer();
  assert.equal(
    response.status,
    status,
    `${method} ${path} expected ${status}, got ${response.status}`
  );
  return response.headers;
}

async function checkCommon(gateway: Gateway) {
  const managed = !gateway.tls;
  const probe = await request(gateway, "/auth/relay-probe");
  assert.deepEqual(await probe.json(), { hostId: gateway.hostId });
  for (const path of [
    "/auth/local-session",
    "/api/auth/local-session",
    "/auth/local-session/",
  ]) {
    await expectStatus(gateway, path, 403, "POST");
  }
  await expectStatus(gateway, "/auth/device", 403, "POST", {
    origin: "https://other.example.test",
  });
  await expectStatus(gateway, "/api/auth/device", 403, "POST", {
    origin: "https://other.example.test",
  });
  await expectStatus(gateway, "/auth/devices", 401, "GET", { cookie: "" });
  const direct = await request(gateway, "/auth/devices", "GET", {
    "x-forwarded-host": "other.example.test",
    "x-forwarded-proto": "http",
    [REMOTE_INGRESS_HEADER]: managed ? "frp" : "cloudflare",
  });
  assert.deepEqual(await direct.json(), {
    host: gateway.headers.host,
    protocol: "https",
    ingress: managed ? "cloudflare" : null,
    path: "/auth/devices",
  });
  const throughNext = await request(gateway, "/api/auth/device", "POST");
  assert.equal(throughNext.status, 200);
  assert.deepEqual(await throughNext.json(), {
    host: null,
    protocol: null,
    ingress: managed ? "cloudflare" : null,
    path: "/auth/device",
  });
}

async function checkManaged(gateway: Gateway, otherCookie: string) {
  for (const path of [
    "/auth/login",
    "/auth/login/",
    "/api/auth/login/",
    "/api/auth/login",
    "/hosting/remote",
    "/api/hosting/remote/pairing",
    "/health",
  ]) {
    await expectStatus(gateway, path, 404);
    await expectStatus(gateway, path, 404, "POST");
  }
  await expectStatus(gateway, "/auth/devices", 421, "GET", {
    host: "other.example.test",
  });
  await expectStatus(gateway, "/auth/devices", 421, "GET", {
    host: `${gateway.headers.host}:5555`,
  });
  await expectStatus(gateway, "/api/auth/devices", 401, "GET", {
    cookie: otherCookie,
  });
  for (const method of ["GET", "HEAD"]) {
    const login = await expectStatus(gateway, "/login", 302, method);
    assert.equal(login.get("location"), "https://accounts.example.test/pair");
  }
  for (const path of ["/auth/devices", "/api/auth/devices", "/sw.js"]) {
    const headers = await expectStatus(gateway, path, 200);
    assert.equal(headers.get("cache-control"), "no-store", path);
  }
  const chunks = await readdir(
    resolve(import.meta.dir, "../../../../../apps/web/.next/static/chunks")
  );
  const chunk = chunks.find((name) => name.endsWith(".js"));
  assert(chunk);
  const asset = await expectStatus(
    gateway,
    `/_next/static/chunks/${chunk}`,
    200
  );
  assert(asset.get("cache-control")?.includes("immutable"));
  const missing = await expectStatus(gateway, "/_next/static/absent.js", 404);
  assert(!missing.get("cache-control")?.includes("immutable"));
}

function connect(gateway: Gateway, override: Record<string, string> = {}) {
  const socket = new WebSocket(`${gateway.address.replace("http", "ws")}/ws`, {
    headers: { ...gateway.headers, ...override },
    tls: gateway.tls,
  });
  return new Promise<WebSocket>((accept, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("Upgrade timed out"));
    }, 3000);
    socket.onopen = () => {
      clearTimeout(timer);
      accept(socket);
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Upgrade rejected"));
    };
  });
}

async function verifyEvents(gateway: Gateway) {
  await assert.rejects(connect(gateway, { cookie: "" }), upgradeRejected);
  await assert.rejects(
    connect(gateway, { origin: "https://other.example.test" }),
    upgradeRejected
  );
  const socket = await connect(gateway);
  try {
    const event = new Promise<unknown>((accept, reject) => {
      const timer = setTimeout(
        () => reject(new Error("No event after command")),
        3000
      );
      socket.onmessage = (message) => {
        clearTimeout(timer);
        accept(message.data);
      };
    });
    const [message] = await Promise.all([
      event,
      expectStatus(gateway, "/api/auth/device", 200, "POST"),
    ]);
    assert.equal(message, "device.updated");
  } finally {
    socket.close();
  }
}

async function p95(action: () => Promise<void>) {
  const samples: number[] = [];
  const warmup = 5;
  for (let index = 0; index < warmup + 50; index++) {
    const start = performance.now();
    await action();
    if (index >= warmup) {
      samples.push(performance.now() - start);
    }
  }
  return samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
}

async function timings(gateway: Gateway) {
  const direct = { ...gateway, address: gateway.direct };
  const command = (host: Gateway) =>
    p95(async () => {
      await expectStatus(host, "/auth/device", 200, "POST");
    });
  const upgrade = (host: Gateway) =>
    p95(async () => {
      (await connect(host)).close();
    });
  for (const [name, measure] of [
    ["command", command],
    ["upgrade", upgrade],
  ] as const) {
    const baseline = await measure(direct);
    const proxied = await measure(gateway);
    console.log(
      `${name} p95 (50 samples) direct ${baseline.toFixed(2)} ms, proxied ${proxied.toFixed(2)} ms`
    );
    assert(
      proxied - baseline <= 10,
      `${name} exceeded the 10 ms p95 overhead budget`
    );
  }
}

let otherCookie = "";
await withGateway(caddy, "frp", async (gateway) => {
  await checkCommon(gateway);
  await expectStatus(gateway, "/health", 200);
  await verifyEvents(gateway);
  otherCookie = gateway.headers.cookie;
});
await withGateway(caddy, "cloudflare", async (gateway) => {
  await checkCommon(gateway);
  await checkManaged(gateway, otherCookie);
  await verifyEvents(gateway);
  await timings(gateway);
});
console.log("Caddy gateway checks passed for frp and Cloudflare.");

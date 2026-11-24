import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { getMigrations } from "better-auth/db/migration";
import { Pool } from "pg";
import { createRelayApp } from "./app";
import { createRelayAuth, INTERNAL_AUTH_HEADER } from "./auth/service";
import { RelayEnrollment } from "./enrollment/service";
import { RelayRegistry } from "./registry/service";
import { testConfig } from "./testing/config";
import { createFrpPlugin, createTunnelVerifier } from "./tunnel/plugin";

describe("relay HTTP authorization", () => {
  test("rejects unauthenticated management, cross-origin commands, and internal headers before storage access", async () => {
    const config = testConfig();
    const database = new Database(":memory:");
    const auth = createRelayAuth(database, config);

    const pool = new Pool({
      host: "127.0.0.1",
      port: 1,
      connectionTimeoutMillis: 100,
    });
    const registry = new RelayRegistry(pool, config);
    const enrollment = new RelayEnrollment(registry, auth, config);
    try {
      await (await getMigrations(auth.auth.options)).runMigrations();
      const app = createRelayApp({ auth, registry, enrollment, config });
      const id = crypto.randomUUID();
      for (const [method, path] of [
        ["GET", "/v1/hosts"],
        ["GET", `/v1/enrollments/${id}`],
        ["POST", `/v1/enrollments/${id}/approve`],
        ["POST", "/v1/pairing/claim"],
        ["DELETE", `/v1/hosts/${id}`],
      ]) {
        const response = await app.handle(
          new Request(`${config.accountOrigin}${path}`, {
            method,
            headers: { origin: config.accountOrigin },
          })
        );
        expect(response.status).toBe(401);
      }
      const hostile = await app.handle(
        new Request(`${config.accountOrigin}/v1/hosts/${id}`, {
          method: "DELETE",
          headers: { origin: "https://attacker.example" },
        })
      );
      expect(hostile.status).toBe(403);
      const internal = await app.handle(
        new Request(`${config.accountOrigin}/api/auth/get-session`, {
          headers: { [INTERNAL_AUTH_HEADER]: "injected" },
        })
      );
      expect(internal.status).toBe(400);
      const portal = await app.handle(new Request(config.accountOrigin));
      expect(portal.status).toBe(200);
      expect(portal.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'"
      );
      expect(await portal.text()).toContain("Your work runs on your machines");
      const pairing = await app.handle(
        new Request(`${config.accountOrigin}/pair`)
      );
      expect(pairing.status).toBe(200);
      expect(pairing.headers.get("cache-control")).toBe("no-store");
      expect(pairing.headers.get("referrer-policy")).toBe("no-referrer");
      expect(pairing.headers.get("content-security-policy")).not.toContain(
        "challenges.cloudflare.com"
      );
      expect(await pairing.text()).toContain("One-time code");
      const signIn = await app.handle(
        new Request(`${config.accountOrigin}/pair/sign-in`)
      );
      expect(signIn.status).toBe(200);
      expect(signIn.headers.get("content-security-policy")).toContain(
        "challenges.cloudflare.com"
      );
      const pausedApp = createRelayApp({
        auth,
        registry,
        enrollment,
        config: { ...config, enrollmentMode: "paused" },
      });
      const paused = await pausedApp.handle(
        new Request(`${config.accountOrigin}/v1/enrollments`, {
          method: "POST",
        })
      );
      expect(paused.status).toBe(503);
      expect(await paused.json()).toEqual({ code: "enrollment_paused" });
    } finally {
      database.close();
      await pool.end();
    }
  });

  test("tunnel plugin rejects malformed credentials and frames without opening routes", async () => {
    const config = testConfig();
    const pool = new Pool({
      host: "127.0.0.1",
      port: 1,
      connectionTimeoutMillis: 100,
    });
    try {
      const registry = new RelayRegistry(pool, config);
      const app = createFrpPlugin(registry, createTunnelVerifier(config));
      for (const [operation, content] of [
        ["Login", { privilege_key: "invalid-jwt" }],
        ["NewProxy", { proxy_type: "tcp", remote_port: 22 }],
        ["Ping", {}],
      ]) {
        const response = await app.handle(
          new Request(`http://localhost/frp?op=${operation}&version=0.1.0`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content }),
          })
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          reject: true,
          reject_reason: "authorization unavailable",
        });
      }
    } finally {
      await pool.end();
    }
  });
});

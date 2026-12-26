import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { REMOTE_INGRESS_HEADER } from "@chorus/contracts";
import { SessionRegistry } from "../auth/session-registry";
import { WorkspaceStore } from "../workspace/store";
import { createHostPairingRoutes } from "./pairing-routes";

const HOST = "h-chorus.hosts.example.net";
const ORIGIN = `https://${HOST}`;
const TOKEN = "pairing-route-session-root";
const ATTEMPT_COOKIE_PATTERN = /__Host-chorus_pair_attempt=([a-f0-9]{64})/;
const SESSION_COOKIE_PATTERN = /__Host-chorus_session=([^;,\s]+)/;
const SESSION_CREDENTIAL_PATTERN = /^v2\.[a-f0-9]{64}$/;

function pairingRequest(cookie: string, intentId: string) {
  return new Request(`${ORIGIN}/auth/pairing/redeem`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie,
      host: HOST,
      origin: ORIGIN,
      [REMOTE_INGRESS_HEADER]: "cloudflare",
    },
    body: JSON.stringify({ handoff: "c".repeat(64), intentId }),
  });
}

describe("remote browser pairing routes", () => {
  test("retries a completed handoff with one session after the device limit clears", async () => {
    const root = mkdtempSync(join(tmpdir(), "chorus-pairing-routes-"));
    const store = new WorkspaceStore(root);
    const registry = new SessionRegistry(store.meta, TOKEN);
    const completions: string[] = [];
    const remote = {
      accountOrigin: "https://accounts.example.com",
      acceptsPairingRequest(request: Request, allowMissingOrigin = true) {
        const origin = request.headers.get("origin");
        return (
          request.headers.get("host") === HOST &&
          (allowMissingOrigin
            ? origin === null || origin === ORIGIN
            : origin === ORIGIN) &&
          request.headers.get(REMOTE_INGRESS_HEADER) === "cloudflare"
        );
      },
      verifyPairingHandoff() {
        return Promise.resolve({
          complete: false,
          expiresAt: Date.now() + 120_000,
        });
      },
      completePairingHandoff(input: unknown) {
        if (
          typeof input === "object" &&
          input !== null &&
          "deviceId" in input &&
          typeof input.deviceId === "string"
        ) {
          completions.push(input.deviceId);
        }
        return Promise.resolve();
      },
    };
    const app = createHostPairingRoutes({ remote, registry, token: TOKEN });
    try {
      for (let index = 0; index < 10; index += 1) {
        registry.issue(Date.now() + 86_400_000, `Existing ${index}`);
      }
      const page = await app.handle(
        new Request(`${ORIGIN}/auth/pairing`, {
          headers: {
            host: HOST,
            [REMOTE_INGRESS_HEADER]: "cloudflare",
          },
        })
      );
      if (page.status !== 200) {
        throw new Error(await page.text());
      }
      expect(page.headers.get("cache-control")).toContain("no-store");
      expect(page.headers.get("referrer-policy")).toBe("no-referrer");
      const pageHtml = await page.text();
      expect(pageHtml).toContain("history.replaceState");
      expect(pageHtml).toContain('href="https://accounts.example.com/pair"');
      const setCookie = page.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("SameSite=Lax");
      const attempt = setCookie.match(ATTEMPT_COOKIE_PATTERN)?.[1];
      expect(attempt).toBeDefined();
      if (!attempt) {
        throw new Error("host did not issue a pairing browser cookie");
      }

      const intentId = crypto.randomUUID();
      const cookie = `__Host-chorus_pair_attempt=${attempt}`;
      const missingOrigin = pairingRequest(cookie, intentId);
      missingOrigin.headers.delete("origin");
      expect((await app.handle(missingOrigin)).status).toBe(404);
      const first = await app.handle(pairingRequest(cookie, intentId));
      expect(first.status).toBe(409);
      expect(registry.list()).toHaveLength(10);
      expect(completions).toEqual([
        registry.pairingDeviceId({
          browserAttempt: attempt,
          intentId,
        }),
      ]);

      const existing = registry.list()[0];
      if (!existing) {
        throw new Error("paired-device limit fixture is empty");
      }
      registry.revokeDevice(existing.deviceId);
      const retry = await app.handle(pairingRequest(cookie, intentId));
      expect(retry.status).toBe(200);
      expect(registry.list()).toHaveLength(10);
      expect(completions).toEqual([
        registry.pairingDeviceId({ browserAttempt: attempt, intentId }),
        registry.pairingDeviceId({ browserAttempt: attempt, intentId }),
      ]);
      const sessionCookie = retry.headers
        .get("set-cookie")
        ?.match(SESSION_COOKIE_PATTERN)?.[1];
      expect(sessionCookie).toMatch(SESSION_CREDENTIAL_PATTERN);
      const session = sessionCookie
        ? registry.verify(sessionCookie.slice("v2.".length))
        : null;
      expect(session?.deviceId).toBe(completions[0]);

      const replays = await Promise.all([
        app.handle(pairingRequest(cookie, intentId)),
        app.handle(pairingRequest(cookie, intentId)),
      ]);
      for (const response of replays) {
        expect(response.status).toBe(200);
        expect(
          response.headers.get("set-cookie")?.match(SESSION_COOKIE_PATTERN)?.[1]
        ).toBe(sessionCookie);
      }
      expect(registry.list()).toHaveLength(10);
    } finally {
      await store.close();
      if (resolve(root).startsWith(`${resolve(tmpdir())}${sep}`)) {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});

import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRelayApp } from "../../apps/relay/src/app";
import { RelayEnrollment } from "../../apps/relay/src/enrollment/service";
import { RelayRegistry } from "../../apps/relay/src/registry/service";
import { createCloudflareFixture } from "../../apps/relay/src/testing/cloudflare";
import { createPostgresFixture } from "../../apps/relay/src/testing/postgres";
import { HostEnrollmentClient } from "../../apps/serve/src/hosting/enrollment-client";
import { HostVault } from "../../apps/serve/src/hosting/vault";

const url = process.env.CHORUS_TEST_POSTGRES_URL;

test.skipIf(!url)(
  "pausing enrollment preserves approved hosts through a lost acknowledgement and restart",
  async () => {
    if (!url) {
      throw new Error("missing test database");
    }
    const db = await createPostgresFixture(url);
    const root = mkdtempSync(join(tmpdir(), "chorus-pause-"));
    const path = join(root, "host");
    const network: {
      fetch(input: string, init?: RequestInit): Promise<Response>;
    } = globalThis;
    const fetchRelay = spyOn(network, "fetch");
    let vault: HostVault | undefined;
    try {
      const { managedConfig: config, relay } = db;
      const { accountOrigin, hostsDomain, tunnelOrigin } = config;
      const operator = { accountOrigin, hostsDomain, tunnelOrigin };
      const provider = createCloudflareFixture();
      function start(paused: boolean) {
        const options = {
          ...config,
          ...(paused && { enrollmentMode: "paused" as const }),
        };
        const registry = new RelayRegistry(db.openPool(), options);
        const enrollment = new RelayEnrollment(
          registry,
          relay,
          options,
          provider.provider,
          db.openPool(2)
        );
        const app = createRelayApp({
          registry,
          enrollment,
          auth: relay,
          config: options,
        });
        return { app, registry, enrollment };
      }
      let worker = start(false);
      let loseAck = true;
      fetchRelay.mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        const target = new URL(request.url);
        if (target.origin !== accountOrigin) {
          throw new Error("unexpected network request");
        }
        const response = await worker.app.handle(request);
        if (
          loseAck &&
          target.pathname === "/v1/enrollments/ack" &&
          response.ok
        ) {
          loseAck = false;
          throw new Error("lost acknowledgement");
        }
        return response;
      });
      const owner = await db.owner();
      const approve = (url: string) =>
        worker.app.handle(
          new Request(
            `${url.replace("/enroll/", "/v1/enrollments/")}/approve`,
            {
              method: "POST",
              headers: owner.headers,
            }
          )
        );
      vault = await HostVault.open(path);
      const client = new HostEnrollmentClient(operator, vault);
      const host = await client.begin("Laptop");
      const pending = {
        hostId: crypto.randomUUID(),
        label: "Pending",
        publicKey: db.publicKey,
      };
      const next = await worker.enrollment.begin(pending);
      expect((await approve(host.verificationUrl)).status).toBe(202);
      expect(await client.poll()).toBe("pending");

      worker = start(true);
      expect((await approve(next.verificationUrl)).status).toBe(503);
      expect((await worker.enrollment.describe(next.enrollmentId)).status).toBe(
        "pending"
      );
      const denied = await worker.app.handle(
        new Request(`${accountOrigin}/v1/enrollments`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...pending, hostId: crypto.randomUUID() }),
        })
      );
      expect(denied.status).toBe(503);
      await worker.enrollment.reconcileCloudflareProvisioning();
      expect(await client.poll()).toBe("approved");
      expect(loseAck).toBe(false);
      expect(vault.connection()?.hostId).toBe(host.hostId);
      expect(vault.enrollment()).not.toBeNull();
      vault.close();
      vault = undefined;
      vault = await HostVault.open(path);
      const restored = new HostEnrollmentClient(operator, vault);
      expect(await restored.poll()).toBe("complete");
      expect(vault.enrollment()).toBeNull();
      expect(vault.connection()?.hostId).toBe(host.hostId);
      await restored.reportPresence(true);
      expect((await worker.registry.listHosts(owner.id))[0]?.state).toBe(
        "connected"
      );
      expect(
        (await restored.beginPairing()).qrUrl.startsWith(
          `${accountOrigin}/pair#`
        )
      ).toBe(true);
      await worker.enrollment.revokeHost(owner.id, host.hostId);
      await expect(restored.reportPresence(true)).rejects.toThrow(
        "host_revoked"
      );
      expect(provider.tunnel).toBeNull();
      expect(provider.records).toHaveLength(0);
    } finally {
      fetchRelay.mockRestore();
      vault?.close();
      rmSync(root, { recursive: true, force: true });
      await db.close();
    }
  },
  20_000
);

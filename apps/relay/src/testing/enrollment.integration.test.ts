import { expect, test } from "bun:test";
import {
  relayEnrollmentChallengeSchema,
  relayEnrollmentPollResponseSchema,
} from "@chorus/contracts";
import { createRelayApp } from "../app";
import {
  CloudflareProviderError,
  type RelayCloudflareProvisioner,
} from "../cloudflare/provider";
import { RelayEnrollment } from "../enrollment/service";
import { createCloudflareFixture } from "./cloudflare";
import { createPostgresFixture } from "./postgres";

const url = process.env.CHORUS_TEST_POSTGRES_URL;
async function setup(provider: RelayCloudflareProvisioner) {
  if (!url) {
    throw new Error("missing fixture url");
  }
  const db = await createPostgresFixture(url);
  const { registry, relay, managedConfig: config, publicKey } = db;
  const worker = () =>
    new RelayEnrollment(registry, relay, config, provider, db.openPool(2));
  const enrollment = worker();
  const app = createRelayApp({ auth: relay, registry, config, enrollment });
  const hostId = crypto.randomUUID();
  const post = (path: string, body: unknown, userHeaders?: Headers) => {
    const headers = new Headers(userHeaders);
    headers.set("content-type", "application/json");
    return app.handle(
      new Request(`${config.accountOrigin}/v1/enrollments${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
    );
  };
  const begin = async () => {
    const response = await post("", {
      hostId,
      publicKey,
      label: "Computer",
      originPort: 2080,
    });
    return relayEnrollmentChallengeSchema.parse(await response.json());
  };
  const approval = (id: string, headers: Headers) =>
    post(`/${id}/approve`, {}, headers);
  return { db, begin, approval, post, hostId, enrollment, worker };
}

test.skipIf(!url)(
  "managed HTTP approval reserves before provider work and permits only the owner to retry",
  async () => {
    let calls = 0;
    const providerReady = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const { db, begin, approval, post, hostId, enrollment, worker } =
      await setup({
        async provision(input) {
          calls++;
          started.resolve();
          await providerReady.promise;
          return {
            ...input,
            tunnelId: crypto.randomUUID(),
            tunnelToken: crypto.randomUUID(),
          };
        },
        remove() {
          return Promise.resolve();
        },
      });
    try {
      const owner = await db.owner();
      const stranger = await db.owner();
      const { enrollmentId, pollSecret } = await begin();
      const poll = { enrollmentId, pollSecret };
      const approved = await Promise.race([
        approval(enrollmentId, owner.headers),
        started.promise.then(() => null),
      ]);
      expect(approved?.status).toBe(202);
      expect(await approved?.json()).toEqual({
        approved: true,
        status: "provisioning",
      });
      expect(calls).toBe(0);
      const job = enrollment.reconcileCloudflareProvisioning();
      await Promise.race([started.promise, job]);
      try {
        expect((await approval(enrollmentId, owner.headers)).status).toBe(202);
        expect((await approval(enrollmentId, stranger.headers)).status).toBe(
          409
        );
        expect((await db.registry.listHosts(owner.id))[0]?.state).toBe(
          "setting_up"
        );
        expect(await (await post("/poll", poll)).json()).toEqual({
          status: "pending",
        });
        await db.registry.pool.query(
          "UPDATE relay_enrollments SET next_attempt_at=now() WHERE enrollment_id=$1",
          [enrollmentId]
        );
        await worker().reconcileCloudflareProvisioning();
        expect(calls).toBe(1);
      } finally {
        providerReady.resolve();
        await job;
      }
      const result = relayEnrollmentPollResponseSchema.parse(
        await (await post("/poll", poll)).json()
      );
      expect(result).toMatchObject({
        status: "approved",
        connection: { hostId, provider: "cloudflare" },
      });
      expect(await (await post("/poll", poll)).json()).toEqual(result);
      expect(await (await post("/ack", poll)).json()).toEqual({
        status: "complete",
      });
      expect(await (await post("/poll", poll)).json()).toEqual({
        status: "complete",
      });
      expect((await approval(enrollmentId, stranger.headers)).status).toBe(409);
      expect((await db.registry.listHosts(owner.id))[0]?.state).toBe("offline");
      expect(calls).toBe(1);
    } finally {
      providerReady.resolve();
      await db.close();
    }
  },
  20_000
);

test.skipIf(!url)(
  "terminal provider failures survive cleanup and permit a fresh enrollment",
  async () => {
    let removed = 0;
    const { db, begin, approval, post, hostId, enrollment, worker } =
      await setup({
        provision() {
          throw new CloudflareProviderError("conflict");
        },
        remove() {
          removed++;
          return Promise.resolve();
        },
      });
    try {
      const owner = await db.owner();
      const { enrollmentId, pollSecret } = await begin();
      expect((await approval(enrollmentId, owner.headers)).status).toBe(202);
      await enrollment.reconcileCloudflareProvisioning();
      expect((await db.registry.findHost(hostId))?.revoked).toBe(true);
      await worker().reconcileCloudflareProvisioning();
      expect(removed).toBe(1);
      expect(await db.registry.findHost(hostId)).toBeNull();
      expect((await enrollment.describe(enrollmentId)).status).toBe("failed");
      expect(
        await (await post("/poll", { enrollmentId, pollSecret })).json()
      ).toEqual({ status: "failed" });
      expect((await begin()).enrollmentId).not.toBe(enrollmentId);
    } finally {
      await db.close();
    }
  },
  20_000
);

test.skipIf(!url)(
  "removal during provisioning closes access immediately and discards the late result",
  async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let removals = 0;
    const { db, enrollment, worker, begin, approval, hostId } = await setup({
      async provision(input) {
        started.resolve();
        await release.promise;
        return {
          ...input,
          tunnelId: crypto.randomUUID(),
          tunnelToken: crypto.randomUUID(),
        };
      },
      remove() {
        removals++;
        return Promise.resolve();
      },
    });
    try {
      const owner = await db.owner();
      const { enrollmentId, pollSecret } = await begin();
      expect((await approval(enrollmentId, owner.headers)).status).toBe(202);
      const job = enrollment.reconcileCloudflareProvisioning();
      try {
        await Promise.race([started.promise, job]);
        await worker().revokeHost(owner.id, hostId);
        expect((await db.registry.findHost(hostId))?.revoked).toBe(true);
        expect(removals).toBe(0);
      } finally {
        release.resolve();
        await job;
      }
      await expect(
        enrollment.poll({ enrollmentId, pollSecret })
      ).rejects.toThrow("invalid_enrollment");
      await worker().reconcileCloudflareProvisioning();
      expect(removals).toBe(1);
      expect(await db.registry.findHost(hostId)).toBeNull();
    } finally {
      release.resolve();
      await db.close();
    }
  },
  20_000
);

test.skipIf(!url)(
  "a restarted worker respects an abandoned lease and bounds provider retries",
  async () => {
    let attempts = 0;
    const { db, begin, approval, enrollment, worker } = await setup({
      provision() {
        attempts++;
        throw new CloudflareProviderError("unavailable");
      },
      remove() {
        return Promise.resolve();
      },
    });
    try {
      const owner = await db.owner();
      const { enrollmentId } = await begin();
      expect((await approval(enrollmentId, owner.headers)).status).toBe(202);
      await db.registry.pool.query(
        "UPDATE relay_enrollments SET provisioning_attempts=6,next_attempt_at=now()+interval '2 minutes' WHERE enrollment_id=$1",
        [enrollmentId]
      );
      const restarted = worker();
      await restarted.reconcileCloudflareProvisioning();
      expect(attempts).toBe(0);
      const expireLease = () =>
        db.registry.pool.query(
          "UPDATE relay_enrollments SET next_attempt_at=now() WHERE enrollment_id=$1",
          [enrollmentId]
        );
      await expireLease();
      await restarted.reconcileCloudflareProvisioning();
      expect(attempts).toBe(1);
      await approval(enrollmentId, owner.headers);
      await restarted.reconcileCloudflareProvisioning();
      expect(attempts).toBe(1);
      await expireLease();
      await worker().reconcileCloudflareProvisioning();
      expect(attempts).toBe(2);
      expect((await enrollment.describe(enrollmentId)).status).toBe("failed");
    } finally {
      await db.close();
    }
  },
  20_000
);

test.skipIf(!url)(
  "an abandoned last lease fails without issuing a ninth provider call",
  async () => {
    let calls = 0;
    const { db, begin, approval, enrollment, worker } = await setup({
      provision() {
        calls++;
        throw new CloudflareProviderError("unavailable");
      },
      remove() {
        return Promise.resolve();
      },
    });
    try {
      const owner = await db.owner();
      const { enrollmentId } = await begin();
      expect((await approval(enrollmentId, owner.headers)).status).toBe(202);
      await db.registry.pool.query(
        "UPDATE relay_enrollments SET provisioning_attempts=8,next_attempt_at=now() WHERE enrollment_id=$1",
        [enrollmentId]
      );
      await worker().reconcileCloudflareProvisioning();
      expect(calls).toBe(0);
      expect((await enrollment.describe(enrollmentId)).status).toBe("failed");
    } finally {
      await db.close();
    }
  },
  20_000
);

test.skipIf(!url)(
  "rolling back to frp keeps managed cleanup working and issues new frp credentials",
  async () => {
    const provider = createCloudflareFixture();
    const { db, begin, approval, hostId } = await setup(provider.provider);
    try {
      const owner = await db.owner();
      const request = await begin();
      expect((await approval(request.enrollmentId, owner.headers)).status).toBe(
        202
      );
      const fallback = new RelayEnrollment(
        db.registry,
        db.relay,
        { ...db.managedConfig, ingressProvider: "frp" },
        provider.provider,
        db.openPool(2)
      );
      await fallback.reconcileCloudflareProvisioning();
      expect((await fallback.describe(request.enrollmentId)).status).toBe(
        "approved"
      );
      expect(provider.records).toHaveLength(1);

      const second = await fallback.begin({
        hostId: crypto.randomUUID(),
        label: "New host",
        publicKey: db.publicKey,
      });
      expect(
        await fallback.approve(second.enrollmentId, owner.id, owner.headers)
      ).toBe("approved");
      const grant = await fallback.poll({
        enrollmentId: second.enrollmentId,
        pollSecret: second.pollSecret,
      });
      expect(grant).toMatchObject({
        status: "approved",
        connection: { serverUrl: db.config.tunnelOrigin },
      });
      await fallback.revokeHost(owner.id, hostId);
      expect(provider.tunnel).toBeNull();
      expect(provider.records).toHaveLength(0);
      expect(await db.registry.listHosts(owner.id)).toHaveLength(1);
    } finally {
      await db.close();
    }
  },
  20_000
);

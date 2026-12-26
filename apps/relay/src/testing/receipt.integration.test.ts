import { expect, test } from "bun:test";
import { RelayEnrollment } from "../enrollment/service";
import { createCloudflareFixture } from "./cloudflare";
import { createPostgresFixture } from "./postgres";

const url = process.env.CHORUS_TEST_POSTGRES_URL;
test.skipIf(!url)(
  "a completed receipt releases pending capacity and permits only bounded retries",
  async () => {
    if (!url) {
      throw new Error("missing fixture url");
    }
    const db = await createPostgresFixture(url);
    try {
      const { managedConfig, registry, relay, publicKey } = db;
      const worker = new RelayEnrollment(
        registry,
        relay,
        { ...managedConfig, maxPendingEnrollments: 1 },
        createCloudflareFixture().provider,
        db.openPool(2)
      );
      const owner = await db.owner();
      const begin = () =>
        worker.begin({
          hostId: crypto.randomUUID(),
          label: "Computer",
          publicKey,
        });
      const { enrollmentId, pollSecret } = await begin();
      const poll = { enrollmentId, pollSecret };
      await expect(begin()).rejects.toThrow("capacity");
      await worker.approve(enrollmentId, owner.id, owner.headers);
      await expect(begin()).rejects.toThrow("capacity");
      await worker.reconcileCloudflareProvisioning();
      const grant = await worker.poll(poll);
      if (grant.status !== "approved") {
        throw new Error("expected a managed grant");
      }
      await expect(begin()).rejects.toThrow("capacity");
      expect(await worker.poll(poll, true)).toEqual({ status: "complete" });
      await begin();
      await worker.pruneExpiredReceipts();
      const receipt = await worker.describe(enrollmentId);
      expect(receipt.expiresAt - Date.now()).toBeGreaterThan(23 * 3_600_000);
      expect(receipt.expiresAt - Date.now()).toBeLessThanOrEqual(
        24 * 3_600_000 + 1000
      );
      expect(await worker.poll(poll)).toEqual({ status: "complete" });
      expect(await worker.poll(poll, true)).toEqual({ status: "complete" });
      expect((await worker.describe(enrollmentId)).expiresAt).toBe(
        receipt.expiresAt
      );
      await expect(
        worker.poll({ ...poll, pollSecret: "a".repeat(64) })
      ).rejects.toThrow("invalid_enrollment");
      await registry.pool.query(
        "UPDATE relay_enrollments SET expires_at=now()-interval '1 second' WHERE enrollment_id=$1",
        [enrollmentId]
      );
      await expect(worker.poll(poll)).rejects.toThrow("invalid_enrollment");
      await worker.pruneExpiredReceipts();
      const rows = await registry.pool.query(
        "SELECT enrollment_id FROM relay_enrollments WHERE enrollment_id=$1",
        [enrollmentId]
      );
      expect(rows.rowCount).toBe(0);
      expect((await registry.findHost(grant.connection.hostId))?.ready).toBe(
        true
      );
    } finally {
      await db.close();
    }
  },
  20_000
);

test.skipIf(!url)(
  "the idle sweep skips busy receipts and removes at most 500 per pass",
  async () => {
    if (!url) {
      throw new Error("missing fixture url");
    }
    const db = await createPostgresFixture(url);
    try {
      const { registry, enrollment, publicKey } = db;
      await registry.pool.query(
        `INSERT INTO relay_enrollments(enrollment_id,poll_digest,host_id,label,public_key,status,expires_at)
       SELECT gen_random_uuid(), repeat('a',64),gen_random_uuid(),'Laptop',$1,
              CASE WHEN i%2=0 THEN 'cancelled' ELSE 'complete' END, now()-interval '1 hour'
       FROM generate_series(1,502) AS i`,
        [JSON.stringify(publicKey)]
      );
      const count = async () => {
        const result = await registry.pool.query<{ total: number }>(
          "SELECT count(*)::int AS total FROM relay_enrollments"
        );
        return result.rows[0].total;
      };
      await registry.transaction(async (client) => {
        await client.query(
          "SELECT enrollment_id FROM relay_enrollments LIMIT 1 FOR UPDATE"
        );
        await enrollment.pruneExpiredReceipts();
        expect(await count()).toBe(2);
        await enrollment.pruneExpiredReceipts();
        expect(await count()).toBe(1);
      });
      await enrollment.pruneExpiredReceipts();
      expect(await count()).toBe(0);
    } finally {
      await db.close();
    }
  },
  20_000
);

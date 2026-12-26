import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RelayCloudflareProvisioner } from "../../apps/relay/src/cloudflare/provider";
import { RelayEnrollment } from "../../apps/relay/src/enrollment/service";
import { RelayPairing } from "../../apps/relay/src/pairing/service";
import { RELAY_RATE_POLICIES } from "../../apps/relay/src/rate-limit/policies";
import { PostgresRelayRateBucketStore } from "../../apps/relay/src/rate-limit/postgres-store";
import { SharedRelayRateLimiter } from "../../apps/relay/src/rate-limit/shared";
import { RelayRegistry } from "../../apps/relay/src/registry/service";
import { createSignedHost } from "../../apps/relay/src/testing/host-proof";
import { createPostgresFixture } from "../../apps/relay/src/testing/postgres";
import { createPairingHost } from "./host";
import { measure } from "./metrics";

type Fixture = Awaited<ReturnType<typeof createPostgresFixture>>;
function createWorker(db: Fixture, provider: RelayCloudflareProvisioner) {
  const { managedConfig: config } = db;
  const registry = new RelayRegistry(db.openPool(), config);
  const sharedRateLimiter = new SharedRelayRateLimiter(
    new PostgresRelayRateBucketStore(registry.pool),
    config.authSecret
  );
  return {
    enrollment: new RelayEnrollment(
      registry,
      db.relay,
      config,
      provider,
      db.openPool(2)
    ),
    pairing: new RelayPairing({ config, registry, sharedRateLimiter }),
    sharedRateLimiter,
  };
}

type Worker = ReturnType<typeof createWorker>;
async function rateChecks(workers: Worker[]) {
  let accepted = 0;
  const policy = RELAY_RATE_POLICIES.pairingClaimAccount;
  const timings = await measure(
    Array.from({ length: 100 }, (_, i) => async () => {
      const abusive = i % 4 < 2;
      const result = await workers[i % 2].sharedRateLimiter.consume(
        policy,
        abusive ? "repeated-account" : `account-${i}`
      );
      if (abusive && result.allowed) {
        accepted++;
      }
      if (!(abusive || result.allowed)) {
        throw new Error("healthy rate decision denied");
      }
    })
  );
  if (accepted !== policy.capacity) {
    throw new Error("unexpected rate budget");
  }
  return timings;
}

export async function runRound(
  connection: string,
  providerDelayMs: number,
  workload: "distinct" | "retry"
) {
  const db = await createPostgresFixture(connection);
  const directory = mkdtempSync(join(tmpdir(), "chorus-relay-load-"));
  const hosts: ReturnType<typeof createPairingHost>[] = [];
  const provisioned = new Set<string>();
  const provider: RelayCloudflareProvisioner = {
    async provision({ hostId, hostname }) {
      if (provisioned.has(hostId)) {
        throw new Error("duplicate provisioning");
      }
      provisioned.add(hostId);
      if (providerDelayMs) {
        await Bun.sleep(providerDelayMs);
      }
      return {
        hostId,
        hostname,
        tunnelId: crypto.randomUUID(),
        tunnelToken: crypto.randomUUID(),
      };
    },
    remove() {
      throw new Error("unexpected removal");
    },
  };
  try {
    const workers = [createWorker(db, provider), createWorker(db, provider)];
    for (let i = 0; i < 50; i++) {
      hosts.push(
        createPairingHost(
          join(directory, String(i)),
          workers[i % 2].pairing,
          db.config.accountOrigin
        )
      );
    }
    const candidates =
      workload === "distinct"
        ? [...hosts, ...Array.from({ length: 50 }, () => createSignedHost())]
        : hosts;
    const requests = await Promise.all(
      candidates.map(async ({ hostId, publicKey }, i) => {
        const account = await db.owner();
        const { enrollmentId } = await workers[i % 2].enrollment.begin({
          hostId,
          publicKey,
          label: "Load fixture",
        });
        return { account, enrollmentId };
      })
    );
    const attempts =
      workload === "distinct" ? requests : [...requests, ...requests];
    const start = performance.now();
    const approval = await measure(
      attempts.map(({ account, enrollmentId }, i) => {
        const worker = workers[(i + Math.floor(i / candidates.length)) % 2];
        return () =>
          worker.enrollment.approve(enrollmentId, account.id, account.headers);
      })
    );
    for (
      let i = 0;
      i < Math.ceil(candidates.length / 20) &&
      provisioned.size < candidates.length;
      i++
    ) {
      await Promise.all(
        workers.map((worker) =>
          worker.enrollment.reconcileCloudflareProvisioning()
        )
      );
    }
    const setupMs = performance.now() - start;
    const ready = await db.registry.pool.query(
      "SELECT host_id FROM relay_enrollments WHERE status='approved' AND credential_envelope IS NOT NULL"
    );
    if (
      approval.failed ||
      provisioned.size !== candidates.length ||
      ready.rowCount !== candidates.length
    ) {
      throw new Error(
        `approval failures=${approval.failed}, provisioned=${provisioned.size}, ready=${ready.rowCount}`
      );
    }
    const rates = await rateChecks(workers);
    const actions = await Promise.all(
      hosts.map((host, index) =>
        host.prepare(requests[index].account.id, index)
      )
    );
    const pairing = await measure(actions);
    return { approval, rates, pairing, setupMs };
  } finally {
    for (const host of hosts) {
      host.close();
    }
    rmSync(directory, { recursive: true, force: true });
    await db.close();
  }
}

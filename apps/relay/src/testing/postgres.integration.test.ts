import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes } from "node:crypto";
import { createRelayPairingManualCode } from "@chorus/contracts";
import { createLocalJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { RelayEnrollment } from "../enrollment/service";
import { RelayPairing } from "../pairing/service";
import { RELAY_RATE_POLICIES } from "../rate-limit/policies";
import { PostgresRelayRateBucketStore } from "../rate-limit/postgres-store";
import { SharedRelayRateLimiter } from "../rate-limit/shared";
import { RelayRegistry, RelayRegistryError } from "../registry/service";
import { createCloudflareFixture, tunnelId } from "./cloudflare";
import { createSignedHost } from "./host-proof";
import { createPostgresFixture } from "./postgres";

const databaseUrl = process.env.CHORUS_TEST_POSTGRES_URL;
const BUCKET_KEY_PATTERN = /^[a-f0-9]{64}$/;

describe.skipIf(!databaseUrl)("relay real PostgreSQL integration", () => {
  let fixture: Awaited<ReturnType<typeof createPostgresFixture>> | undefined;
  function database() {
    if (!fixture) {
      throw new Error("PostgreSQL fixture is unavailable");
    }
    return fixture;
  }
  beforeAll(async () => {
    if (!databaseUrl) {
      throw new Error("PostgreSQL test connection is required");
    }
    fixture = await createPostgresFixture(databaseUrl);
  }, 30_000);
  beforeEach(async () => {
    await database().registry.pool.query(
      "TRUNCATE relay_pairing_continuations, relay_host_proof_nonces, relay_pairing_intents, relay_connections, relay_hosts, relay_enrollments, relay_rate_limit_buckets"
    );
  });

  test("enforces one shared account budget across separate relay workers", async () => {
    const { registry, config } = database();
    const firstWorker = new SharedRelayRateLimiter(
      new PostgresRelayRateBucketStore(registry.pool),
      config.authSecret
    );
    const secondWorker = new SharedRelayRateLimiter(
      new PostgresRelayRateBucketStore(registry.pool),
      config.authSecret
    );
    const attempts = await Promise.all(
      Array.from({ length: 24 }, (_, index) =>
        (index % 2 === 0 ? firstWorker : secondWorker).consume(
          RELAY_RATE_POLICIES.hostApprovalAccount,
          "verified-account"
        )
      )
    );

    expect(attempts.filter((attempt) => attempt.allowed)).toHaveLength(3);
    expect(
      attempts
        .filter((attempt) => !attempt.allowed)
        .every((attempt) => attempt.retryAfterSeconds > 0)
    ).toBe(true);
    const buckets = await registry.pool.query<{ bucket_key: string }>(
      "SELECT bucket_key FROM relay_rate_limit_buckets"
    );
    expect(buckets.rows).toHaveLength(1);
    expect(buckets.rows[0]?.bucket_key).toMatch(BUCKET_KEY_PATTERN);
    expect(buckets.rows[0]?.bucket_key).not.toContain("verified-account");
    await registry.pool.query(
      "UPDATE relay_rate_limit_buckets SET tokens=0,updated_at=now()-interval '5 minutes'"
    );
    expect(
      (
        await secondWorker.consume(
          RELAY_RATE_POLICIES.hostApprovalAccount,
          "verified-account"
        )
      ).allowed
    ).toBe(true);
  }, 20_000);
  afterAll(async () => {
    await fixture?.close();
  });

  test("declines an exhausted bucket without waiting for another worker's row lock", async () => {
    const { config, registry, openPool } = database();
    const pool = openPool(1);
    await pool.query("SET lock_timeout = '250ms'");
    const limiter = new SharedRelayRateLimiter(
      new PostgresRelayRateBucketStore(pool),
      config.authSecret
    );
    const policy = RELAY_RATE_POLICIES.hostApprovalAccount;
    const consume = () => limiter.consume(policy, "owner");
    for (let i = 0; i < policy.capacity; i++) {
      expect((await consume()).allowed).toBe(true);
    }
    await registry.transaction(async (client) => {
      const locked = await client.query(
        "SELECT bucket_key FROM relay_rate_limit_buckets FOR UPDATE"
      );
      expect(locked.rowCount).toBe(1);
      expect((await consume()).allowed).toBe(false);
    });
    await registry.pool.query(
      "UPDATE relay_rate_limit_buckets SET tokens=0,updated_at=now()-interval '5 minutes'"
    );
    expect((await consume()).allowed).toBe(true);
    expect((await consume()).allowed).toBe(false);
  });

  test("serializes concurrent per-account reservations without oversubscribing", async () => {
    const { registry, owner, publicKey } = database();
    const account = await owner();
    const results = await Promise.allSettled(
      Array.from({ length: 24 }, () =>
        registry.transaction((client) =>
          registry.reserveHost(client, {
            accountId: account.id,
            hostId: crypto.randomUUID(),
            label: "Laptop",
            publicKey,
          })
        )
      )
    );
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(3);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(RelayRegistryError);
        expect(result.reason.code).toBe("host_limit");
      }
    }
    expect(await registry.listHosts(account.id)).toHaveLength(3);
    const independent = await owner();
    await database().reserve(independent.id);
    expect(await registry.listHosts(independent.id)).toHaveLength(1);
  }, 20_000);

  test("admits exactly 100 concurrent online hosts at the production registry limit", async () => {
    const { registry: fixtureRegistry, reserve, owner, config } = database();
    const registry = new RelayRegistry(fixtureRegistry.pool, {
      ...config,
      maxOnlineHosts: 100,
    });
    const accounts: Awaited<ReturnType<typeof owner>>[] = [];
    for (let index = 0; index < 35; index++) {
      accounts.push(await owner());
    }
    const hosts = await Promise.all(
      accounts.flatMap((account) =>
        Array.from({ length: 3 }, () => reserve(account.id))
      )
    );
    const results = await Promise.allSettled(
      hosts.map((host) => registry.admit(host, crypto.randomUUID()))
    );
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(100);
    const failures = results.filter((result) => result.status === "rejected");
    expect(failures).toHaveLength(5);
    for (const result of failures) {
      expect(result.reason.code).toBe("capacity");
    }
    const count = await registry.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM relay_connections"
    );
    expect(count.rows[0]?.count).toBe(100);
  }, 30_000);

  test("a host identity cannot be registered to two accounts concurrently", async () => {
    const { registry, owner, publicKey } = database();
    const owners = [await owner(), await owner()];
    const hostId = crypto.randomUUID();
    const results = await Promise.allSettled(
      owners.map((account) =>
        registry.transaction((client) =>
          registry.reserveHost(client, {
            accountId: account.id,
            hostId,
            label: "Host",
            publicKey,
          })
        )
      )
    );
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(1);
    const failures = results.filter((result) => result.status === "rejected");
    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason.code).toBe("host_conflict");
  });

  test("enforces global online capacity and invalidates revoked/expired connections", async () => {
    const { registry, reserve, owner } = database();
    const first = await owner();
    const second = await owner();
    const hosts = await Promise.all([
      reserve(first.id),
      reserve(first.id),
      reserve(first.id),
      reserve(second.id),
      reserve(second.id),
      reserve(second.id),
    ]);
    const runs = hosts.map(() => crypto.randomUUID());
    const results = await Promise.allSettled(
      hosts.map((id, index) => registry.admit(id, runs[index] ?? ""))
    );
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(2);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason.code).toBe("capacity");
      }
    }
    const active = results.findIndex((result) => result.status === "fulfilled");
    const host = hosts[active];
    const run = runs[active];
    if (!(host && run)) {
      throw new Error("no admitted host");
    }
    expect(await registry.connection(run, true)).not.toBeNull();
    await expect(registry.admit(host, crypto.randomUUID())).rejects.toThrow(
      "host_conflict"
    );
    const registration = await registry.findHost(host);
    if (!registration) {
      throw new Error("registration missing");
    }
    const stranger = registration.account_id === first.id ? second : first;
    await expect(registry.revokeHost(stranger.id, host)).rejects.toThrow(
      "host_not_found"
    );
    expect(await registry.connection(run)).not.toBeNull();
    await registry.revokeHost(registration.account_id, host);
    expect(await registry.connection(run)).toBeNull();
    await expect(registry.admit(host, crypto.randomUUID())).rejects.toThrow(
      "host_not_found"
    );
    await registry.pool.query(
      "UPDATE relay_connections SET last_seen=now() - interval '46 seconds'"
    );
    const next = hosts.find((id) => id !== host);
    if (!next) {
      throw new Error("fixture host missing");
    }
    const nextRun = crypto.randomUUID();
    await registry.admit(next, nextRun);
    expect(await registry.connection(nextRun)).not.toBeNull();
  }, 20_000);

  test("rolls back reservation failures and releases the pooled transaction", async () => {
    const { registry, owner, publicKey, reserve } = database();
    const account = await owner();
    const hostId = crypto.randomUUID();
    await expect(
      registry.transaction(async (client) => {
        await registry.reserveHost(client, {
          accountId: account.id,
          hostId,
          label: "Host",
          publicKey,
        });
        throw new Error("fixture rollback");
      })
    ).rejects.toThrow("fixture rollback");
    expect(await registry.findHost(hostId)).toBeNull();
    expect(await registry.listHosts(account.id)).toHaveLength(0);
    await reserve(account.id, hostId);
    expect(await registry.findHost(hostId)).not.toBeNull();
    expect(registry.pool.waitingCount).toBe(0);
  });

  test("failed unauthenticated enrollment approval rolls back and remains retryable", async () => {
    const { registry, enrollment, publicKey, owner } = database();
    const request = await enrollment.begin({
      hostId: crypto.randomUUID(),
      label: "Laptop",
      publicKey,
    });
    const account = await owner();
    await expect(
      enrollment.approve(request.enrollmentId, account.id, new Headers())
    ).rejects.toThrow();
    expect(await registry.listHosts(account.id)).toHaveLength(0);
    expect((await enrollment.describe(request.enrollmentId)).status).toBe(
      "pending"
    );
    await enrollment.approve(request.enrollmentId, account.id, account.headers);
    expect(await registry.listHosts(account.id)).toHaveLength(1);
  }, 20_000);

  test("managed reservations interoperate with exclusive writers and serialize the last seven slots", async () => {
    const { registry, config, openPool, publicKey, owner } = database();
    const pool = openPool(1);
    await pool.query("SET default_transaction_isolation='repeatable read'");
    const worker = new RelayRegistry(pool, {
      ...config,
      maxCloudflareTunnels: 8,
    });
    const account = await owner();
    const probe = async () => {
      const result = await registry.pool.query<{
        exclusive: boolean;
        shared: boolean;
      }>(
        "SELECT pg_try_advisory_xact_lock(17475,3) AS exclusive, pg_try_advisory_xact_lock_shared(17475,3) AS shared"
      );
      return result.rows[0];
    };
    for (const shared of [true, false]) {
      await worker.transaction(async (client) => {
        const isolation = await client.query("SHOW transaction_isolation");
        expect(isolation.rows[0].transaction_isolation).toBe("read committed");
        await worker.reserveHost(client, {
          accountId: account.id,
          hostId: crypto.randomUUID(),
          label: "Laptop",
          publicKey,
          ingressProvider: "cloudflare",
          ready: false,
        });
        expect(await probe()).toEqual({ exclusive: false, shared });
      });
      expect(await probe()).toEqual({ exclusive: true, shared: true });
    }
  }, 20_000);

  test("two pools reserve only available managed slots and roll back the excess jobs", async () => {
    const {
      registry,
      relay,
      publicKey,
      owner,
      managedConfig: config,
      openPool,
    } = database();
    const workers = Array.from(
      { length: 2 },
      () =>
        new RelayEnrollment(
          new RelayRegistry(openPool(), {
            ...config,
            maxCloudflareTunnels: 10,
          }),
          relay,
          config,
          createCloudflareFixture([]).provider,
          openPool(2)
        )
    );
    const accounts = await Promise.all(
      Array.from({ length: 6 }, () => owner())
    );
    const requests = await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        workers[i % 2].begin({
          hostId: crypto.randomUUID(),
          label: "Laptop",
          publicKey,
        })
      )
    );
    const results = await Promise.allSettled(
      requests.map(({ enrollmentId }, i) => {
        const account = accounts[i % accounts.length];
        return workers[(i + Math.floor(i / accounts.length)) % 2].approve(
          enrollmentId,
          account.id,
          account.headers
        );
      })
    );
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(10);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(RelayRegistryError);
        expect(["host_limit", "capacity"]).toContain(result.reason.code);
      }
    }
    const pending = await registry.pool.query(
      "SELECT enrollment_id FROM relay_enrollments WHERE status='pending'"
    );
    expect(pending.rowCount).toBe(14);
    for (const account of accounts) {
      expect((await registry.listHosts(account.id)).length).toBeLessThanOrEqual(
        config.maxHostsPerAccount
      );
    }
  }, 20_000);

  test("workers recover a single tunnel after lost responses and retain its quota until cleanup", async () => {
    const {
      registry,
      relay,
      publicKey,
      owner,
      managedConfig: config,
      openPool,
    } = database();
    const account = await owner();
    const hostId = crypto.randomUUID();
    const cloudflare = createCloudflareFixture([
      "createTunnel",
      "createDns",
      "getToken",
      "deleteDns",
    ]);
    const worker = () =>
      new RelayEnrollment(
        new RelayRegistry(openPool(), {
          ...config,
          maxCloudflareTunnels: 1,
        }),
        relay,
        config,
        cloudflare.provider,
        openPool(2)
      );
    const first = worker();
    const request = await first.begin({
      hostId,
      label: "Cloudflare host",
      publicKey,
      originPort: 2080,
    });
    const poll = {
      enrollmentId: request.enrollmentId,
      pollSecret: request.pollSecret,
    };

    expect(
      await first.approve(request.enrollmentId, account.id, account.headers)
    ).toBe("provisioning");
    await first.reconcileCloudflareProvisioning();
    expect((await first.describe(request.enrollmentId)).status).toBe(
      "provisioning"
    );
    expect(cloudflare.tunnel?.id).toBe(tunnelId);
    expect(cloudflare.records).toHaveLength(1);

    const second = worker();
    const third = worker();
    await registry.pool.query(
      "UPDATE relay_enrollments SET next_attempt_at=now() WHERE enrollment_id=$1",
      [request.enrollmentId]
    );
    await Promise.all([
      second.reconcileCloudflareProvisioning(),
      third.reconcileCloudflareProvisioning(),
    ]);
    const approved = await second.poll(poll);
    if (approved.status !== "approved") {
      throw new Error("Cloudflare enrollment was not approved");
    }
    expect(approved.connection).toMatchObject({
      hostId,
      hostname: `h-${hostId.replaceAll("-", "")}.${config.hostsDomain}`,
      provider: "cloudflare",
      tunnelId,
      tunnelToken: "opaque-tunnel-token",
    });
    expect(await third.poll(poll)).toEqual(approved);
    expect(
      cloudflare.calls
        .filter((call) => call.method === "POST")
        .map((call) => call.path.split("/").at(-1))
    ).toEqual(["cfd_tunnel", "dns_records"]);
    expect(
      cloudflare.calls.filter((call) => call.path.endsWith("/token"))
    ).toHaveLength(2);
    const envelope = await registry.pool.query<{ value: string }>(
      "SELECT credential_envelope AS value FROM relay_enrollments WHERE enrollment_id=$1",
      [request.enrollmentId]
    );
    expect(envelope.rows[0]?.value).not.toContain("opaque-tunnel-token");

    await expect(second.revokeHost(account.id, hostId)).rejects.toMatchObject({
      code: "unavailable",
    });
    expect((await registry.listHosts(account.id))[0]?.state).toBe("removing");
    expect(cloudflare.records).toHaveLength(0);
    expect(cloudflare.tunnel?.id).toBe(tunnelId);
    await expect(third.poll(poll)).rejects.toThrow("invalid_enrollment");
    const next = await third.begin({
      hostId: crypto.randomUUID(),
      label: "Next host",
      publicKey,
    });
    const approveNext = () =>
      third.approve(next.enrollmentId, account.id, account.headers);
    await expect(approveNext()).rejects.toThrow("capacity");
    await registry.pool.query(
      "UPDATE relay_hosts SET cleanup_after=now() WHERE host_id=$1",
      [hostId]
    );
    await Promise.all([
      second.reconcileCloudflareProvisioning(),
      third.reconcileCloudflareProvisioning(),
    ]);
    expect(cloudflare.tunnel).toBeNull();
    expect(cloudflare.records).toHaveLength(0);
    expect(await registry.findHost(hostId)).toBeNull();
    await expect(third.poll(poll)).rejects.toThrow("invalid_enrollment");
    await approveNext();
    await third.reconcileCloudflareProvisioning();
    expect((await third.describe(next.enrollmentId)).status).toBe("approved");
  }, 20_000);

  async function pairingHost() {
    const { registry, config, owner } = database();
    const account = await owner();
    const { hostId, publicKey, hostRequest } = createSignedHost();
    await registry.transaction(async (client) => {
      await registry.reserveHost(client, {
        accountId: account.id,
        hostId,
        label: "VPS",
        publicKey,
        ingressProvider: "cloudflare",
        ready: true,
      });
    });
    const pairing = new RelayPairing({
      config,
      registry,
      sharedRateLimiter: new SharedRelayRateLimiter(
        new PostgresRelayRateBucketStore(registry.pool),
        config.authSecret
      ),
    });
    return { account, hostId, pairing, hostRequest, registry };
  }

  test("an intent retained by an older paused host cannot be claimed", async () => {
    const { account, hostId, pairing, hostRequest, registry } =
      await pairingHost();
    const qrSecret = randomBytes(32).toString("base64url");
    await pairing.createIntent(
      hostRequest("/v1/hosts/pairing", {
        intentId: crypto.randomUUID(),
        qrSecret,
        manualCode: createRelayPairingManualCode(),
      })
    );
    const { continuation } = await pairing.createContinuation(
      { method: "qr", secret: qrSecret },
      "127.0.0.1"
    );
    await registry.pool.query(
      "UPDATE relay_hosts SET cloudflare_status='paused' WHERE host_id=$1",
      [hostId]
    );
    const claim = () => pairing.claim({ continuation }, account.id);
    await expect(claim()).rejects.toThrow("invalid");
    await pairing.recordPresence(
      hostRequest("/v1/hosts/presence", { ready: true })
    );
    await expect(claim()).rejects.toThrow("invalid");
  });

  test("an intent arriving after the host pauses cannot start a new pairing", async () => {
    const { pairing, hostRequest } = await pairingHost();
    await pairing.recordPresence(
      hostRequest("/v1/hosts/presence", { ready: false, paused: true })
    );
    const create = () =>
      pairing.createIntent(
        hostRequest("/v1/hosts/pairing", {
          intentId: crypto.randomUUID(),
          manualCode: createRelayPairingManualCode(),
          qrSecret: randomBytes(32).toString("base64url"),
        })
      );
    await expect(create()).rejects.toThrow("invalid");
    await pairing.recordPresence(
      hostRequest("/v1/hosts/presence", { ready: true })
    );
    expect((await create()).expiresAt).toBeGreaterThan(Date.now());
  });

  test.each([
    "pending",
    "claimed",
    "complete",
  ] as const)("after pause and resume only completed pairings remain valid (initial state %s)", async (state) => {
    const { account, pairing, hostRequest } = await pairingHost();
    const intentId = crypto.randomUUID();
    const qrSecret = randomBytes(32).toString("base64url");
    await pairing.createIntent(
      hostRequest("/v1/hosts/pairing", {
        intentId,
        qrSecret,
        manualCode: createRelayPairingManualCode(),
      })
    );
    const { continuation } = await pairing.createContinuation(
      { method: "qr", secret: qrSecret },
      "127.0.0.1"
    );
    const claim = () => pairing.claim({ continuation }, account.id);
    const pauseResume = async () => {
      await pairing.recordPresence(
        hostRequest("/v1/hosts/presence", { paused: true, ready: false })
      );
      await pairing.recordPresence(
        hostRequest("/v1/hosts/presence", { ready: true })
      );
    };
    if (state === "pending") {
      await pauseResume();
      await expect(claim()).rejects.toThrow("invalid");
      return;
    }
    const { handoff } = await claim();
    const payload = {
      intentId,
      handoff,
      browserAttempt: randomBytes(32).toString("hex"),
    };
    const deviceId = randomBytes(16).toString("hex");
    const verify = () =>
      pairing.verifyHandoff(hostRequest("/v1/hosts/pairing/verify", payload));
    const complete = () =>
      pairing.completeHandoff(
        hostRequest("/v1/hosts/pairing/complete", { ...payload, deviceId })
      );
    await verify();
    if (state === "claimed") {
      await pauseResume();
      await expect(verify()).rejects.toThrow("invalid");
      await expect(complete()).rejects.toThrow("invalid");
      return;
    }
    await complete();
    await pauseResume();
    expect(await verify()).toMatchObject({ complete: true, intentId });
    expect(await complete()).toEqual({ complete: true });
  });

  test("prunes expired pairing intents without removing active claims or completed recovery", async () => {
    const { registry, hostId } = await pairingHost();
    const current = crypto.randomUUID();
    const recovering = crypto.randomUUID();
    await registry.pool.query(
      `INSERT INTO relay_pairing_intents(intent_id,host_id,qr_digest,manual_digest,state,expires_at,claim_expires_at)
       VALUES
       ($1,$2,repeat('a',64),repeat('b',64),'claimed',now()-interval '1 minute',now()+interval '1 minute'),
       ($3,$2,repeat('c',64),repeat('d',64),'complete',now()-interval '6 minutes',now()-interval '7 minutes'),
       ($4,$2,repeat('e',64),repeat('f',64),'complete',now()-interval '6 minutes',now()-interval '9 minutes'),
       ($5,$2,repeat('1',64),repeat('2',64),'cancelled',now()-interval '6 minutes',NULL)`,
      [current, hostId, recovering, crypto.randomUUID(), crypto.randomUUID()]
    );
    const other = await pairingHost();
    await other.pairing.createIntent(
      other.hostRequest("/v1/hosts/pairing", {
        intentId: crypto.randomUUID(),
        qrSecret: randomBytes(32).toString("base64url"),
        manualCode: createRelayPairingManualCode(),
      })
    );
    const retained = await registry.pool.query<{ intent_id: string }>(
      "SELECT intent_id FROM relay_pairing_intents WHERE host_id=$1",
      [hostId]
    );
    expect(retained.rows.map((row) => row.intent_id).sort()).toEqual(
      [current, recovering].sort()
    );
  });

  test("races QR and manual claims and binds retries to the winning browser and device", async () => {
    const { account, hostId, pairing, hostRequest, registry } =
      await pairingHost();
    const stranger = await database().owner();
    const { config } = database();
    const intentId = crypto.randomUUID();
    const manualCode = createRelayPairingManualCode();
    const qrSecret = randomBytes(32).toString("base64url");
    expect((await registry.listHosts(account.id))[0]?.online).toBe(false);
    const heartbeat = hostRequest("/v1/hosts/presence", {});
    expect(await pairing.recordPresence(heartbeat)).toEqual({ accepted: true });
    expect((await registry.listHosts(account.id))[0]?.online).toBe(true);
    await expect(pairing.recordPresence(heartbeat)).rejects.toThrow();
    await registry.pool.query(
      "UPDATE relay_hosts SET cloudflare_seen_at=now()-interval '76 seconds' WHERE host_id=$1",
      [hostId]
    );
    expect((await registry.listHosts(account.id))[0]?.online).toBe(false);
    const intent = await pairing.createIntent(
      hostRequest("/v1/hosts/pairing", { intentId, manualCode, qrSecret })
    );
    expect(intent.expiresAt).toBeGreaterThan(Date.now());
    const manual = await pairing.createContinuation(
      { method: "manual", code: manualCode.toLowerCase().replace("-", " ") },
      "127.0.0.1"
    );
    await expect(
      pairing.claim({ continuation: manual.continuation }, stranger.id)
    ).rejects.toThrow("invalid");
    const qr = await pairing.createContinuation(
      { method: "qr", secret: qrSecret },
      "127.0.0.1"
    );
    const claims = await Promise.allSettled(
      [manual, qr].map(async ({ continuation }) => ({
        continuation,
        claim: await pairing.claim({ continuation }, account.id),
      }))
    );
    const successes = claims.filter((result) => result.status === "fulfilled");
    const failures = claims.filter((result) => result.status === "rejected");
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason).toMatchObject({ code: "invalid" });
    const winner = successes[0]?.value;
    if (!winner) {
      throw new Error("Neither browser claimed the pairing intent");
    }
    const { claim, continuation } = winner;
    expect(claim).toMatchObject({ hostId, label: "VPS" });
    expect(new URL(claim.handoffUrl).hostname).toBe(
      `h-${hostId.replaceAll("-", "")}.${config.hostsDomain}`
    );

    const browserAttempt = randomBytes(32).toString("hex");
    const handoffPayload = { browserAttempt, handoff: claim.handoff, intentId };
    const verified = await pairing.verifyHandoff(
      hostRequest("/v1/hosts/pairing/verify", handoffPayload)
    );
    expect(verified).toMatchObject({ intentId });
    await expect(
      pairing.verifyHandoff(
        hostRequest("/v1/hosts/pairing/verify", {
          ...handoffPayload,
          browserAttempt: randomBytes(32).toString("hex"),
        })
      )
    ).rejects.toThrow("invalid");

    const completePayload = {
      ...handoffPayload,
      deviceId: randomBytes(16).toString("hex"),
    };
    expect(
      await pairing.completeHandoff(
        hostRequest("/v1/hosts/pairing/complete", completePayload)
      )
    ).toEqual({ complete: true });
    expect(
      await pairing.verifyHandoff(
        hostRequest("/v1/hosts/pairing/verify", handoffPayload)
      )
    ).toMatchObject({ complete: true, intentId });
    await expect(
      pairing.completeHandoff(
        hostRequest("/v1/hosts/pairing/complete", {
          ...completePayload,
          deviceId: randomBytes(16).toString("hex"),
        })
      )
    ).rejects.toThrow("invalid");
    const retriedClaim = await pairing.claim({ continuation }, account.id);
    expect(retriedClaim).toMatchObject({
      complete: true,
      handoff: claim.handoff,
      handoffUrl: claim.handoffUrl,
    });
    expect(
      await pairing.completeHandoff(
        hostRequest("/v1/hosts/pairing/complete", completePayload)
      )
    ).toEqual({ complete: true });
    await registry.pool.query(
      "UPDATE relay_pairing_intents SET claim_expires_at=now()-interval '9 minutes' WHERE intent_id=$1",
      [intentId]
    );
    await expect(
      pairing.verifyHandoff(
        hostRequest("/v1/hosts/pairing/verify", handoffPayload)
      )
    ).rejects.toThrow("invalid");
    await expect(
      pairing.completeHandoff(
        hostRequest("/v1/hosts/pairing/complete", completePayload)
      )
    ).rejects.toThrow("invalid");
  }, 20_000);

  test("delivers a real PostgreSQL-backed machine grant once and rejects replay after revocation", async () => {
    const { registry, relay, enrollment, publicKey, owner, config } =
      database();
    const account = await owner();
    const hostId = crypto.randomUUID();
    const request = await enrollment.begin({
      hostId,
      label: "Laptop",
      publicKey,
    });
    const poll = {
      enrollmentId: request.enrollmentId,
      pollSecret: request.pollSecret,
    };
    expect(await enrollment.poll(poll)).toEqual({ status: "pending" });
    await expect(
      enrollment.poll({ ...poll, pollSecret: "0".repeat(64) })
    ).rejects.toThrow("invalid_enrollment");
    await enrollment.approve(request.enrollmentId, account.id, account.headers);
    const approved = await enrollment.poll(poll);
    if (approved.status !== "approved") {
      throw new Error("enrollment not approved");
    }
    const approvedConnection = approved.connection;
    if (!("clientSecret" in approvedConnection)) {
      throw new Error("the frp fixture returned a non-frp connection");
    }
    const envelope = await registry.pool.query<{ credential_envelope: string }>(
      "SELECT credential_envelope FROM relay_enrollments WHERE enrollment_id=$1",
      [request.enrollmentId]
    );
    expect(envelope.rows[0]?.credential_envelope).not.toContain(
      approvedConnection.clientSecret
    );
    const tokenRequest = () =>
      relay.auth.handler(
        new Request(`${config.issuer}/oauth2/token`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            authorization: `Basic ${Buffer.from(`${approvedConnection.clientId}:${approvedConnection.clientSecret}`).toString("base64")}`,
          },
          body: new URLSearchParams({
            grant_type: "client_credentials",
            scope: "relay:connect",
            resource: config.tunnelAudience,
            audience: config.tunnelAudience,
          }),
        })
      );
    const response = await tokenRequest();
    expect(response.status).toBe(200);
    const token = z
      .object({ access_token: z.string(), expires_in: z.number().max(300) })
      .parse(await response.json());
    const keyResponse = await relay.auth.handler(
      new Request(`${config.issuer}/jwks`)
    );
    const keys = z
      .object({ keys: z.array(z.record(z.string(), z.unknown())) })
      .parse(await keyResponse.json());
    const verified = await jwtVerify(
      token.access_token,
      createLocalJWKSet(keys),
      {
        issuer: config.issuer,
        audience: config.tunnelAudience,
        algorithms: ["RS256"],
        typ: "at+jwt",
      }
    );
    expect(verified.payload.host_id).toBe(hostId);
    expect(verified.payload.token_kind).toBe("relay_host");
    expect(await enrollment.poll(poll, true)).toEqual({ status: "complete" });
    expect(await enrollment.poll(poll)).toEqual({ status: "complete" });
    const delivered = await registry.pool.query<{
      credential_envelope: string | null;
    }>(
      "SELECT credential_envelope FROM relay_enrollments WHERE enrollment_id=$1",
      [request.enrollmentId]
    );
    expect(delivered.rows[0]?.credential_envelope).toBeNull();
    const run = crypto.randomUUID();
    await registry.admit(hostId, run);
    await registry.revokeHost(account.id, hostId);
    expect(await registry.connection(run)).toBeNull();
    await relay.disableMachineClient(
      account.headers,
      approvedConnection.clientId
    );
    expect((await tokenRequest()).status).toBeGreaterThanOrEqual(400);
  }, 20_000);

  test("serializes duplicate approvals and rejects expired pending challenges", async () => {
    const { registry, enrollment, publicKey, owner } = database();
    const account = await owner();
    const request = await enrollment.begin({
      hostId: crypto.randomUUID(),
      label: "Laptop",
      publicKey,
    });
    const results = await Promise.allSettled([
      enrollment.approve(request.enrollmentId, account.id, account.headers),
      enrollment.approve(request.enrollmentId, account.id, account.headers),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(await registry.listHosts(account.id)).toHaveLength(1);
    const pending = await enrollment.begin({
      hostId: crypto.randomUUID(),
      label: "Other host",
      publicKey,
    });
    await registry.pool.query(
      "UPDATE relay_enrollments SET expires_at=now() - interval '1 second' WHERE enrollment_id=$1",
      [pending.enrollmentId]
    );
    await expect(enrollment.describe(pending.enrollmentId)).rejects.toThrow(
      "invalid_enrollment"
    );
    await expect(
      enrollment.poll({
        enrollmentId: pending.enrollmentId,
        pollSecret: pending.pollSecret,
      })
    ).rejects.toThrow("invalid_enrollment");
    await enrollment.begin({
      hostId: crypto.randomUUID(),
      label: "Fresh",
      publicKey,
    });
    const removed = await registry.pool.query(
      "SELECT 1 FROM relay_enrollments WHERE enrollment_id=$1",
      [pending.enrollmentId]
    );
    expect(removed.rowCount).toBe(0);
  }, 20_000);
});

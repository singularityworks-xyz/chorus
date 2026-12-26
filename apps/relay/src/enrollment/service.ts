import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type RelayEnrollmentRequest,
  relayEnrollmentDescriptionSchema,
  relayEnrollmentPollSchema,
  relayEnrollmentRequestSchema,
  relayMachineConnectionSchema,
} from "@chorus/contracts";
import { SecretEnvelope } from "@chorus/security";
import { z } from "zod";
import type { RelayAuth } from "../auth/service";
import {
  CloudflareProviderError,
  CloudflareTunnelProvider,
  type RelayCloudflareProvisioner,
} from "../cloudflare/provider";
import type { RelayConfig } from "../config/relay-config";
import { RELAY_RATE_POLICIES } from "../rate-limit/policies";
import { PostgresRelayRateBucketStore } from "../rate-limit/postgres-store";
import { SharedRelayRateLimiter } from "../rate-limit/shared";
import { type RelayRegistry, RelayRegistryError } from "../registry/service";
import { tryWithHostLock } from "./host-lock";
import { type ProvisioningJob, provisionDueHost } from "./provisioning";

const enrollmentSchema = relayEnrollmentDescriptionSchema.extend({
  pollDigest: z.string().length(64),
  envelope: z.string().nullable(),
  expiresAt: z.date(),
});

const ENROLLMENT_COLUMNS = `enrollment_id AS "enrollmentId", poll_digest AS "pollDigest", host_id AS "hostId", label, public_key AS "publicKey", origin_port AS "originPort", CASE WHEN provisioning_failed THEN 'failed' ELSE status END AS status, credential_envelope AS envelope, expires_at AS "expiresAt"`;

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export class RelayEnrollment {
  readonly #registry: RelayRegistry;
  readonly #auth: RelayAuth;
  readonly #config: RelayConfig;
  readonly #envelope: SecretEnvelope;
  readonly #cloudflare: RelayCloudflareProvisioner | null;
  readonly #lockPool: RelayRegistry["pool"];
  readonly #running = new Set<"cleanup" | "provision">();

  constructor(
    registry: RelayRegistry,
    auth: RelayAuth,
    config: RelayConfig,
    cloudflareProvider?: RelayCloudflareProvisioner,
    lockPool = registry.pool
  ) {
    this.#registry = registry;
    this.#lockPool = lockPool;
    this.#auth = auth;
    this.#config = config;
    this.#envelope = new SecretEnvelope(
      config.authSecret,
      "relay-enrollment-delivery:v1"
    );
    if (cloudflareProvider) {
      this.#cloudflare = cloudflareProvider;
    } else if (
      config.cloudflareAccountId &&
      config.cloudflareApiToken &&
      config.cloudflareZoneDomain &&
      config.cloudflareZoneId
    ) {
      const accountId = config.cloudflareAccountId;
      const rateLimiter = new SharedRelayRateLimiter(
        new PostgresRelayRateBucketStore(registry.pool),
        config.authSecret
      );
      this.#cloudflare = new CloudflareTunnelProvider({
        accountId: config.cloudflareAccountId,
        apiToken: config.cloudflareApiToken,
        beforeRequest: async () => {
          for (let attempt = 0; attempt < 20; attempt += 1) {
            const budget = await rateLimiter.consume(
              RELAY_RATE_POLICIES.providerApi,
              accountId
            );
            if (budget.allowed) {
              return;
            }
            await delay(Math.min(budget.retryAfterSeconds * 1000, 15_000));
          }
          throw new CloudflareProviderError("unavailable");
        },
        hostsDomain: config.hostsDomain,
        zoneDomain: config.cloudflareZoneDomain,
        zoneId: config.cloudflareZoneId,
      });
    } else {
      this.#cloudflare = null;
    }
  }

  async begin(input: RelayEnrollmentRequest) {
    const request = relayEnrollmentRequestSchema.parse(input);
    const enrollmentId = crypto.randomUUID();
    const pollSecret = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 300_000);
    await this.#registry.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(17475, 2)");
      await client.query(
        `DELETE FROM relay_enrollments AS e WHERE expires_at < now()
         AND status <> 'provisioning'
         AND (status NOT IN ('complete','cancelled') OR host_id=$1)
         AND NOT (status='approved' AND EXISTS (
           SELECT 1 FROM relay_hosts h WHERE h.host_id=e.host_id AND h.ingress_provider='cloudflare'
         ))`,
        [request.hostId]
      );
      await client.query(
        `DELETE FROM relay_enrollments WHERE host_id=$1 AND provisioning_failed
         AND NOT EXISTS (SELECT 1 FROM relay_hosts WHERE host_id=$1)`,
        [request.hostId]
      );
      const pending = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM relay_enrollments WHERE status IN ('pending','provisioning','approved')"
      );
      if ((pending.rows[0]?.count ?? 0) >= this.#config.maxPendingEnrollments) {
        throw new RelayRegistryError("capacity");
      }
      const exists = await client.query(
        "SELECT 1 FROM relay_hosts WHERE host_id=$1 UNION ALL SELECT 1 FROM relay_enrollments WHERE host_id=$1",
        [request.hostId]
      );
      if (exists.rowCount) {
        throw new RelayRegistryError("host_conflict");
      }
      await client.query(
        "INSERT INTO relay_enrollments(enrollment_id,poll_digest,host_id,label,public_key,origin_port,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [
          enrollmentId,
          digest(pollSecret),
          request.hostId,
          request.label,
          JSON.stringify(request.publicKey),
          request.originPort,
          expiresAt,
        ]
      );
    });
    return {
      enrollmentId,
      pollSecret,
      expiresAt: expiresAt.getTime(),
      verificationUrl: `${this.#config.accountOrigin}/enroll/${enrollmentId}`,
    };
  }

  async pruneExpiredReceipts() {
    await this.#registry.pool.query(
      `WITH expired AS (
         SELECT enrollment_id FROM relay_enrollments
         WHERE status IN ('complete','cancelled') AND expires_at <= now()
         ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED
       )
       DELETE FROM relay_enrollments e USING expired
       WHERE e.enrollment_id = expired.enrollment_id`
    );
  }

  async describe(enrollmentId: string) {
    z.uuid().parse(enrollmentId);
    const result = await this.#registry.pool.query(
      `SELECT ${ENROLLMENT_COLUMNS} FROM relay_enrollments WHERE enrollment_id=$1 AND expires_at > now()`,
      [enrollmentId]
    );
    if (!result.rows[0]) {
      throw new RelayRegistryError("invalid_enrollment");
    }
    const row = enrollmentSchema.parse(result.rows[0]);
    return {
      enrollmentId,
      label: row.label,
      hostId: row.hostId,
      originPort: row.originPort,
      publicKey: row.publicKey,
      status: row.status,
      expiresAt: row.expiresAt.getTime(),
    };
  }

  async approve(
    enrollmentId: string,
    accountId: string,
    headers: Headers
  ): Promise<"approved" | "provisioning"> {
    z.uuid().parse(enrollmentId);
    // A relay switched back to frp can retain Cloudflare credentials to
    // reconcile earlier reservations and remove existing tunnels.
    if (this.#config.ingressProvider === "cloudflare") {
      return this.#reserveCloudflare(enrollmentId, accountId);
    }
    let createdClientId: string | undefined;
    try {
      await this.#registry.transaction(async (client) => {
        const result = await client.query(
          `SELECT ${ENROLLMENT_COLUMNS} FROM relay_enrollments WHERE enrollment_id=$1 AND expires_at > now() FOR UPDATE`,
          [enrollmentId]
        );
        if (!result.rows[0]) {
          throw new RelayRegistryError("invalid_enrollment");
        }
        const row = enrollmentSchema.parse(result.rows[0]);
        if (row.status !== "pending") {
          throw new RelayRegistryError("invalid_enrollment");
        }
        const hostname = await this.#registry.reserveHost(client, {
          accountId,
          ...row,
        });
        const credentials = await this.#auth.createMachineClient(
          headers,
          row.hostId
        );
        createdClientId = credentials.client_id;
        await this.#registry.attachClient(
          client,
          row.hostId,
          credentials.client_id
        );
        const connection = relayMachineConnectionSchema.parse({
          audience: this.#config.tunnelAudience,
          clientId: credentials.client_id,
          clientSecret: credentials.client_secret,
          hostId: row.hostId,
          hostname,
          issuer: this.#config.issuer,
          serverUrl: this.#config.tunnelOrigin,
          tokenEndpoint: `${this.#config.issuer}/oauth2/token`,
        });
        await client.query(
          "UPDATE relay_enrollments SET status='approved',credential_envelope=$2 WHERE enrollment_id=$1",
          [
            enrollmentId,
            this.#envelope.seal(enrollmentId, JSON.stringify(connection)),
          ]
        );
      });
      return "approved";
    } catch (error) {
      if (createdClientId) {
        await this.#auth
          .disableMachineClient(headers, createdClientId)
          .catch(() => undefined);
      }
      throw error;
    }
  }

  async poll(input: unknown, acknowledge = false) {
    const request = relayEnrollmentPollSchema.parse(input);
    return await this.#registry.transaction(async (client) => {
      const result = await client.query(
        `SELECT ${ENROLLMENT_COLUMNS} FROM relay_enrollments WHERE enrollment_id=$1 AND expires_at > now() FOR UPDATE`,
        [request.enrollmentId]
      );
      if (!result.rows[0]) {
        throw new RelayRegistryError("invalid_enrollment");
      }
      const row = enrollmentSchema.parse(result.rows[0]);
      if (
        !timingSafeEqual(
          Buffer.from(row.pollDigest),
          Buffer.from(digest(request.pollSecret))
        )
      ) {
        throw new RelayRegistryError("invalid_enrollment");
      }
      if (row.status === "failed") {
        return { status: "failed" as const };
      }
      if (row.status === "complete") {
        return { status: "complete" as const };
      }
      if (
        (row.status === "pending" || row.status === "provisioning") &&
        !acknowledge
      ) {
        return { status: "pending" as const };
      }
      if (row.status !== "approved" || !row.envelope) {
        throw new RelayRegistryError("invalid_enrollment");
      }
      if (acknowledge) {
        await client.query(
          "UPDATE relay_enrollments SET status='complete',credential_envelope=NULL WHERE enrollment_id=$1",
          [row.enrollmentId]
        );
        return { status: "complete" as const };
      }
      const connection = relayMachineConnectionSchema.parse(
        JSON.parse(this.#envelope.open(row.enrollmentId, row.envelope))
      );
      return { status: "approved" as const, connection };
    });
  }

  async revokeHost(accountId: string, hostId: string): Promise<void> {
    const host = await this.#registry.revokeHost(accountId, hostId);
    if (host.ingressProvider === "frp") {
      await this.#registry.forgetRevokedHost(accountId, hostId);
      return;
    }
    await this.#cleanRevokedHost(accountId, hostId);
  }

  async #cleanRevokedHost(accountId: string, hostId: string) {
    const provider = this.#cloudflare;
    if (!provider) {
      throw new CloudflareProviderError("unavailable");
    }
    await tryWithHostLock(this.#lockPool, hostId, async () => {
      const result = await this.#registry.pool.query<{ hostname: string }>(
        `UPDATE relay_hosts SET cleanup_after=now()+interval '1 minute'
         WHERE host_id=$1 AND account_id=$2 AND revoked AND ingress_provider='cloudflare'
           AND cleanup_after<=now() RETURNING hostname`,
        [hostId, accountId]
      );
      const current = result.rows[0];
      if (!current) {
        return;
      }
      await provider.remove(hostId, current.hostname);
      await this.#registry.forgetRevokedHost(accountId, hostId);
    });
  }

  async reconcileCloudflareProvisioning() {
    if (!this.#cloudflare) {
      return;
    }
    await Promise.all([this.#runPass("cleanup"), this.#runPass("provision")]);
  }

  async #runPass(kind: "cleanup" | "provision") {
    if (this.#running.has(kind)) {
      return;
    }
    this.#running.add(kind);
    try {
      if (kind === "cleanup") {
        await this.#reconcileRevocations();
      } else {
        await this.#reconcileProvisioning();
      }
    } finally {
      this.#running.delete(kind);
    }
  }

  async #reconcileRevocations() {
    const revoked = await this.#registry.pool.query<{
      accountId: string;
      hostId: string;
    }>(
      `SELECT account_id AS "accountId", host_id AS "hostId" FROM relay_hosts
       WHERE ingress_provider='cloudflare' AND revoked AND cleanup_after <= now()
       ORDER BY cleanup_after LIMIT 20`
    );
    for (const host of revoked.rows) {
      await this.#cleanRevokedHost(host.accountId, host.hostId).catch(
        () => undefined
      );
    }
  }

  async #reconcileProvisioning() {
    const provider = this.#cloudflare;
    if (!provider) {
      return;
    }
    const due = await this.#registry.pool.query<
      ProvisioningJob & { expired: boolean }
    >(
      `SELECT h.host_id AS "hostId", e.enrollment_id AS "enrollmentId",h.account_id AS "accountId",e.provisioning_attempts AS attempts,e.expires_at <= now() AS expired
       FROM relay_enrollments e JOIN relay_hosts h USING(host_id)
       WHERE h.ingress_provider='cloudflare' AND NOT h.revoked
         AND e.next_attempt_at <= now()
         AND (e.status='provisioning' OR (e.status='approved' AND e.expires_at <= now()))
       ORDER BY e.next_attempt_at LIMIT 20`
    );
    const dependencies = {
      registry: this.#registry,
      provider,
      envelope: this.#envelope,
    };
    for (const job of due.rows) {
      await tryWithHostLock(this.#lockPool, job.hostId, () =>
        job.expired
          ? this.#expireCloudflareProvisioning(job)
          : provisionDueHost(dependencies, job)
      );
    }
  }

  #reserveCloudflare(enrollmentId: string, accountId: string) {
    return this.#registry.transaction(async (client) => {
      const result = await client.query(
        `SELECT ${ENROLLMENT_COLUMNS} FROM relay_enrollments WHERE enrollment_id=$1 AND expires_at>now() FOR UPDATE`,
        [enrollmentId]
      );
      if (!result.rows[0]) {
        throw new RelayRegistryError("invalid_enrollment");
      }
      const row = enrollmentSchema.parse(result.rows[0]);
      if (row.status !== "pending") {
        if (row.status === "cancelled" || row.status === "failed") {
          throw new RelayRegistryError("invalid_enrollment");
        }
        const owned = await client.query(
          "SELECT 1 FROM relay_hosts WHERE host_id=$1 AND account_id=$2 AND ingress_provider='cloudflare' AND NOT revoked",
          [row.hostId, accountId]
        );
        if (owned.rowCount !== 1) {
          throw new RelayRegistryError("invalid_enrollment");
        }
        return row.status === "provisioning"
          ? ("provisioning" as const)
          : ("approved" as const);
      }
      await this.#registry.reserveHost(client, {
        ...row,
        accountId,
        ingressProvider: "cloudflare",
        ready: false,
      });
      await client.query(
        "UPDATE relay_enrollments SET status='provisioning',expires_at=now()+INTERVAL '1 day',next_attempt_at=now() WHERE enrollment_id=$1",
        [enrollmentId]
      );
      return "provisioning" as const;
    });
  }

  async #expireCloudflareProvisioning({
    enrollmentId,
    accountId,
  }: ProvisioningJob) {
    const provider = this.#cloudflare;
    if (!provider) {
      return;
    }
    const result = await this.#registry.pool.query<{
      hostId: string;
      hostname: string;
    }>(
      `SELECT h.host_id AS "hostId",h.hostname FROM relay_enrollments e
         JOIN relay_hosts h USING(host_id)
         WHERE e.enrollment_id=$1 AND e.status IN ('provisioning','approved')
         AND e.expires_at <= now() AND h.account_id=$2
         AND h.ingress_provider='cloudflare' AND NOT h.revoked`,
      [enrollmentId, accountId]
    );
    const host = result.rows[0];
    if (!host) {
      return;
    }
    try {
      await provider.remove(host.hostId, host.hostname);
      await this.#registry.transaction(async (client) => {
        await client.query(
          "UPDATE relay_enrollments SET status='cancelled',credential_envelope=NULL WHERE enrollment_id=$1 AND status IN ('provisioning','approved') AND expires_at <= now()",
          [enrollmentId]
        );
        await client.query(
          "DELETE FROM relay_hosts WHERE host_id=$1 AND account_id=$2 AND ingress_provider='cloudflare' AND NOT revoked",
          [host.hostId, accountId]
        );
      });
    } catch {
      await this.#registry.pool
        .query(
          "UPDATE relay_enrollments SET provisioning_attempts=provisioning_attempts+1,next_attempt_at=now()+(LEAST(900,15*power(2,LEAST(provisioning_attempts,6))) * INTERVAL '1 second') WHERE enrollment_id=$1 AND status IN ('provisioning','approved')",
          [enrollmentId]
        )
        .catch(() => undefined);
    }
  }
}

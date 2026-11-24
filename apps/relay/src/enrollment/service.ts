import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type RelayEnrollmentRequest,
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

const enrollmentSchema = relayEnrollmentRequestSchema.extend({
  enrollmentId: z.uuid(),
  pollDigest: z.string().length(64),
  status: z.enum([
    "pending",
    "provisioning",
    "approved",
    "complete",
    "cancelled",
  ]),
  envelope: z.string().nullable(),
  expiresAt: z.date(),
  nextAttemptAt: z.date(),
});

const ENROLLMENT_COLUMNS = `enrollment_id AS "enrollmentId", poll_digest AS "pollDigest", host_id AS "hostId", label, public_key AS "publicKey", origin_port AS "originPort", status, credential_envelope AS envelope, expires_at AS "expiresAt", next_attempt_at AS "nextAttemptAt"`;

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
  #reconciling = false;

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
         AND NOT (status='approved' AND EXISTS (
           SELECT 1 FROM relay_hosts h WHERE h.host_id=e.host_id AND h.ingress_provider='cloudflare'
         ))`
      );
      const pending = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM relay_enrollments"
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
  ): Promise<void> {
    z.uuid().parse(enrollmentId);
    if (this.#cloudflare) {
      await this.#approveCloudflare(enrollmentId, accountId, true);
      return;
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
    const lock = await this.#lockPool.connect();
    const lockName = `chorus-cloudflare-host:${hostId}`;
    let lockHeld = false;
    try {
      await lock.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
        lockName,
      ]);
      lockHeld = true;
      const current = await this.#registry.findHost(hostId);
      if (!current?.revoked || current.account_id !== accountId) {
        return;
      }
      await this.#registry.pool.query(
        "UPDATE relay_hosts SET cleanup_after=now()+INTERVAL '1 minute' WHERE host_id=$1 AND revoked",
        [hostId]
      );
      await this.#cleanRevokedHost(accountId, hostId, host.hostname);
    } finally {
      if (lockHeld) {
        await lock
          .query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
            lockName,
          ])
          .catch(() => undefined);
      }
      lock.release();
    }
  }

  async #cleanRevokedHost(
    accountId: string,
    hostId: string,
    hostname: string
  ): Promise<void> {
    if (!this.#cloudflare) {
      throw new CloudflareProviderError("unavailable");
    }
    await this.#cloudflare.remove(hostId, hostname);
    await this.#registry.forgetRevokedHost(accountId, hostId);
  }

  async reconcileCloudflareProvisioning(): Promise<void> {
    if (!this.#cloudflare || this.#reconciling) {
      return;
    }
    this.#reconciling = true;
    try {
      await this.#reconcileCloudflare();
    } finally {
      this.#reconciling = false;
    }
  }

  async #reconcileCloudflare(): Promise<void> {
    const revoked = await this.#registry.pool.query<{
      accountId: string;
      hostId: string;
    }>(
      `SELECT account_id AS "accountId", host_id AS "hostId" FROM relay_hosts
       WHERE ingress_provider='cloudflare' AND revoked AND cleanup_after <= now()
       ORDER BY cleanup_after LIMIT 20`
    );
    for (const host of revoked.rows) {
      await this.revokeHost(host.accountId, host.hostId).catch(() => undefined);
    }
    const due = await this.#registry.pool.query<{
      accountId: string;
      enrollmentId: string;
      expiresAt: Date;
    }>(
      `SELECT e.enrollment_id AS "enrollmentId",h.account_id AS "accountId",e.expires_at AS "expiresAt"
       FROM relay_enrollments e JOIN relay_hosts h USING(host_id)
       WHERE h.ingress_provider='cloudflare' AND NOT h.revoked
         AND e.next_attempt_at <= now()
         AND (e.status='provisioning' OR (e.status='approved' AND e.expires_at <= now()))
       ORDER BY e.next_attempt_at LIMIT 20`
    );
    for (const row of due.rows) {
      if (row.expiresAt.getTime() <= Date.now()) {
        await this.#expireCloudflareProvisioning(
          row.enrollmentId,
          row.accountId
        );
      } else {
        await this.#approveCloudflare(
          row.enrollmentId,
          row.accountId,
          false
        ).catch(() => undefined);
      }
    }
  }

  async #approveCloudflare(
    enrollmentId: string,
    accountId: string,
    forceRetry: boolean
  ): Promise<void> {
    const provider = this.#cloudflare;
    if (!provider) {
      throw new CloudflareProviderError("unavailable");
    }
    const identity = await this.#registry.pool.query<{ hostId: string }>(
      'SELECT host_id AS "hostId" FROM relay_enrollments WHERE enrollment_id=$1',
      [enrollmentId]
    );
    const hostId = z.uuid().safeParse(identity.rows[0]?.hostId);
    if (!hostId.success) {
      throw new RelayRegistryError("invalid_enrollment");
    }
    const lock = await this.#lockPool.connect();
    let lockHeld = false;
    try {
      await lock.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
        `chorus-cloudflare-host:${hostId.data}`,
      ]);
      lockHeld = true;
      const claim = await this.#registry.transaction(async (client) => {
        const result = await client.query(
          `SELECT ${ENROLLMENT_COLUMNS} FROM relay_enrollments WHERE enrollment_id=$1 AND expires_at > now() FOR UPDATE`,
          [enrollmentId]
        );
        if (!result.rows[0]) {
          throw new RelayRegistryError("invalid_enrollment");
        }
        const row = enrollmentSchema.parse(result.rows[0]);
        if (row.status === "approved" || row.status === "complete") {
          return null;
        }
        if (row.status === "pending") {
          const hostname = await this.#registry.reserveHost(client, {
            accountId,
            ...row,
            ingressProvider: "cloudflare",
            ready: false,
          });
          await client.query(
            "UPDATE relay_enrollments SET status='provisioning',expires_at=now()+INTERVAL '1 day',next_attempt_at=now()+INTERVAL '2 minutes' WHERE enrollment_id=$1",
            [enrollmentId]
          );
          return { hostId: row.hostId, hostname, originPort: row.originPort };
        }
        if (
          row.status !== "provisioning" ||
          (!forceRetry && row.nextAttemptAt.getTime() > Date.now())
        ) {
          return null;
        }
        const hostResult = await client.query<{ hostname: string }>(
          "SELECT hostname FROM relay_hosts WHERE host_id=$1 AND account_id=$2 AND ingress_provider='cloudflare' AND NOT revoked AND NOT ready",
          [row.hostId, accountId]
        );
        const hostname = hostResult.rows[0]?.hostname;
        if (!hostname) {
          throw new RelayRegistryError("invalid_enrollment");
        }
        await client.query(
          "UPDATE relay_enrollments SET next_attempt_at=now()+INTERVAL '2 minutes' WHERE enrollment_id=$1",
          [enrollmentId]
        );
        return { hostId: row.hostId, hostname, originPort: row.originPort };
      });
      if (!claim) {
        return;
      }
      const tunnel = await provider.provision(claim);
      const connection = relayMachineConnectionSchema.parse({
        hostId: tunnel.hostId,
        hostname: tunnel.hostname,
        provider: "cloudflare",
        tunnelId: tunnel.tunnelId,
        tunnelToken: tunnel.tunnelToken,
      });
      await this.#registry.transaction(async (client) => {
        const enrollment = await client.query(
          "SELECT status FROM relay_enrollments WHERE enrollment_id=$1 AND host_id=$2 AND expires_at > now() FOR UPDATE",
          [enrollmentId, claim.hostId]
        );
        if (enrollment.rows[0]?.status !== "provisioning") {
          throw new RelayRegistryError("invalid_enrollment");
        }
        const host = await client.query(
          "UPDATE relay_hosts SET ready=TRUE WHERE host_id=$1 AND account_id=$2 AND ingress_provider='cloudflare' AND NOT revoked AND NOT ready RETURNING host_id",
          [claim.hostId, accountId]
        );
        if (host.rowCount !== 1) {
          throw new RelayRegistryError("host_not_found");
        }
        await client.query(
          "UPDATE relay_enrollments SET status='approved',credential_envelope=$2,provisioning_attempts=0 WHERE enrollment_id=$1",
          [
            enrollmentId,
            this.#envelope.seal(enrollmentId, JSON.stringify(connection)),
          ]
        );
      });
    } catch (error) {
      await this.#registry.pool
        .query(
          "UPDATE relay_enrollments SET provisioning_attempts=provisioning_attempts+1,next_attempt_at=now()+(LEAST(900,15*power(2,LEAST(provisioning_attempts,6))) * INTERVAL '1 second') WHERE enrollment_id=$1 AND status='provisioning'",
          [enrollmentId]
        )
        .catch(() => undefined);
      throw error;
    } finally {
      if (lockHeld) {
        await lock
          .query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
            `chorus-cloudflare-host:${hostId.data}`,
          ])
          .catch(() => undefined);
      }
      lock.release();
    }
  }

  async #expireCloudflareProvisioning(
    enrollmentId: string,
    accountId: string
  ): Promise<void> {
    const provider = this.#cloudflare;
    if (!provider) {
      return;
    }
    const identity = await this.#registry.pool.query<{ hostId: string }>(
      'SELECT host_id AS "hostId" FROM relay_enrollments WHERE enrollment_id=$1',
      [enrollmentId]
    );
    const hostId = z.uuid().safeParse(identity.rows[0]?.hostId);
    if (!hostId.success) {
      return;
    }
    const lock = await this.#lockPool.connect();
    let lockHeld = false;
    try {
      await lock.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
        `chorus-cloudflare-host:${hostId.data}`,
      ]);
      lockHeld = true;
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
    } finally {
      if (lockHeld) {
        await lock
          .query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
            `chorus-cloudflare-host:${hostId.data}`,
          ])
          .catch(() => undefined);
      }
      lock.release();
    }
  }
}

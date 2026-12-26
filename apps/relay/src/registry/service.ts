import type { HostPublicKey } from "@chorus/contracts";
import {
  hostPublicKeySchema,
  relayDirectoryStateSchema,
} from "@chorus/contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { TunnelHost } from "../tunnel/policy";

export const RELAY_SCHEMA = `
CREATE TABLE IF NOT EXISTS relay_hosts (
  host_id UUID PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
  public_key JSONB NOT NULL,
  hostname TEXT UNIQUE NOT NULL,
  client_id TEXT UNIQUE,
  ingress_provider TEXT NOT NULL DEFAULT 'frp' CHECK(ingress_provider IN ('frp','cloudflare')),
  ready BOOLEAN NOT NULL DEFAULT TRUE,
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS relay_hosts_account ON relay_hosts(account_id);
CREATE TABLE IF NOT EXISTS relay_connections (
  host_id UUID PRIMARY KEY REFERENCES relay_hosts(host_id) ON DELETE CASCADE,
  run_id TEXT UNIQUE NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS relay_enrollments (
  enrollment_id UUID PRIMARY KEY,
  poll_digest TEXT NOT NULL,
  host_id UUID UNIQUE NOT NULL,
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
  public_key JSONB NOT NULL,
  origin_port INTEGER NOT NULL DEFAULT 2080 CHECK(origin_port BETWEEN 1 AND 65535),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','complete','cancelled')),
  credential_envelope TEXT,
  provisioning_attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS relay_enrollments_expiry ON relay_enrollments(expires_at);
CREATE TABLE IF NOT EXISTS relay_pairing_intents (
  intent_id UUID PRIMARY KEY,
  host_id UUID NOT NULL REFERENCES relay_hosts(host_id) ON DELETE CASCADE,
  qr_digest TEXT NOT NULL CHECK(length(qr_digest)=64),
  manual_digest TEXT NOT NULL CHECK(length(manual_digest)=64),
  state TEXT NOT NULL CHECK(state IN ('pending','claimed','complete','cancelled')),
  expires_at TIMESTAMPTZ NOT NULL,
  claim_continuation_digest TEXT,
  handoff_digest TEXT,
  claim_expires_at TIMESTAMPTZ,
  host_browser_digest TEXT,
  completed_device_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS relay_pairing_active_host ON relay_pairing_intents(host_id)
  WHERE state IN ('pending','claimed');
CREATE UNIQUE INDEX IF NOT EXISTS relay_pairing_active_qr_digest ON relay_pairing_intents(qr_digest)
  WHERE state IN ('pending','claimed');
CREATE UNIQUE INDEX IF NOT EXISTS relay_pairing_active_manual_digest ON relay_pairing_intents(manual_digest)
  WHERE state IN ('pending','claimed');
CREATE INDEX IF NOT EXISTS relay_pairing_intent_expiry ON relay_pairing_intents(expires_at);
CREATE TABLE IF NOT EXISTS relay_pairing_continuations (
  continuation_digest TEXT PRIMARY KEY CHECK(length(continuation_digest)=64),
  secret_digest TEXT NOT NULL CHECK(length(secret_digest)=64),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS relay_pairing_continuation_expiry ON relay_pairing_continuations(expires_at);
CREATE TABLE IF NOT EXISTS relay_host_proof_nonces (
  host_id UUID NOT NULL REFERENCES relay_hosts(host_id) ON DELETE CASCADE,
  nonce_digest TEXT NOT NULL CHECK(length(nonce_digest)=64),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(host_id,nonce_digest)
);
CREATE INDEX IF NOT EXISTS relay_host_proof_nonce_expiry ON relay_host_proof_nonces(expires_at);
CREATE TABLE IF NOT EXISTS relay_rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY CHECK(length(bucket_key) = 64),
  tokens DOUBLE PRECISION NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS relay_rate_limit_buckets_expiry ON relay_rate_limit_buckets(expires_at);
ALTER TABLE relay_hosts ADD COLUMN IF NOT EXISTS ingress_provider TEXT NOT NULL DEFAULT 'frp';
ALTER TABLE relay_hosts ADD COLUMN IF NOT EXISTS ready BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE relay_hosts ADD COLUMN IF NOT EXISTS cloudflare_seen_at TIMESTAMPTZ;
ALTER TABLE relay_hosts ADD COLUMN IF NOT EXISTS cloudflare_status TEXT;
ALTER TABLE relay_hosts ADD COLUMN IF NOT EXISTS cleanup_after TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS relay_hosts_cleanup ON relay_hosts(cleanup_after) WHERE revoked AND ingress_provider='cloudflare';
ALTER TABLE relay_hosts DROP CONSTRAINT IF EXISTS relay_hosts_ingress_provider_check;
ALTER TABLE relay_hosts ADD CONSTRAINT relay_hosts_ingress_provider_check CHECK(ingress_provider IN ('frp','cloudflare'));
ALTER TABLE relay_enrollments ADD COLUMN IF NOT EXISTS origin_port INTEGER NOT NULL DEFAULT 2080;
ALTER TABLE relay_enrollments ADD COLUMN IF NOT EXISTS provisioning_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE relay_enrollments ADD COLUMN IF NOT EXISTS provisioning_failed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE relay_enrollments ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE relay_enrollments DROP CONSTRAINT IF EXISTS relay_enrollments_origin_port_check;
ALTER TABLE relay_enrollments ADD CONSTRAINT relay_enrollments_origin_port_check CHECK(origin_port BETWEEN 1 AND 65535);
ALTER TABLE relay_enrollments DROP CONSTRAINT IF EXISTS relay_enrollments_status_check;
ALTER TABLE relay_enrollments ADD CONSTRAINT relay_enrollments_status_check CHECK(status IN ('pending','provisioning','approved','complete','cancelled'));
`;

const hostRowSchema = z.object({
  host_id: z.uuid(),
  account_id: z.string().min(1),
  client_id: z.string().nullable(),
  label: z.string().min(1).max(80),
  hostname: z.string(),
  public_key: hostPublicKeySchema,
  revoked: z.boolean(),
  online: z.boolean().default(false),
  ingress_provider: z.enum(["frp", "cloudflare"]).default("frp"),
  ready: z.boolean().default(true),
});

export type RelayHost = z.infer<typeof hostRowSchema>;

type RegistryErrorCode =
  | "host_not_found"
  | "host_limit"
  | "capacity"
  | "host_conflict"
  | "invalid_enrollment";

export class RelayRegistryError extends Error {
  readonly code: RegistryErrorCode;

  constructor(code: RegistryErrorCode) {
    super(code);
    this.code = code;
    this.name = "RelayRegistryError";
  }
}

export class RelayRegistry {
  readonly pool: Pool;
  readonly #hostsDomain: string;
  readonly #maxHostsPerAccount: number;
  readonly #maxOnlineHosts: number;
  readonly #maxCloudflareTunnels: number;

  constructor(
    pool: Pool,
    options: {
      hostsDomain: string;
      maxHostsPerAccount: number;
      maxOnlineHosts: number;
      maxCloudflareTunnels?: number;
    }
  ) {
    this.pool = pool;
    this.#hostsDomain = options.hostsDomain;
    this.#maxHostsPerAccount = options.maxHostsPerAccount;
    this.#maxOnlineHosts = options.maxOnlineHosts;
    this.#maxCloudflareTunnels = options.maxCloudflareTunnels ?? 150;
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const value = await work(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async listHosts(accountId: string) {
    const result = await this.pool.query(
      `SELECT h.*, CASE
        WHEN h.revoked THEN 'removing'
        WHEN NOT h.ready THEN 'setting_up'
        WHEN h.ingress_provider='cloudflare' AND h.cloudflare_status='paused' THEN 'paused'
        WHEN h.ingress_provider='cloudflare'
          AND COALESCE(h.cloudflare_status, 'connected')='connected'
          AND h.cloudflare_seen_at > now() - interval '75 seconds' THEN 'connected'
        WHEN h.ingress_provider='frp'
          AND c.last_seen > now() - interval '45 seconds' THEN 'connected'
        ELSE 'offline'
       END AS state,
       CASE WHEN h.ingress_provider='cloudflare' THEN h.cloudflare_seen_at ELSE c.last_seen END AS "lastSeenAt"
       FROM relay_hosts h LEFT JOIN relay_connections c USING(host_id)
       WHERE h.account_id=$1 AND (h.ingress_provider='cloudflare' OR (NOT h.revoked AND h.ready))
       ORDER BY h.created_at`,
      [accountId]
    );
    return hostRowSchema
      .extend({
        state: relayDirectoryStateSchema,
        lastSeenAt: z.date().nullable(),
      })
      .array()
      .parse(result.rows)
      .map((host) => ({ ...host, online: host.state === "connected" }));
  }

  async findHost(hostId: string): Promise<RelayHost | null> {
    const result = await this.pool.query(
      "SELECT * FROM relay_hosts WHERE host_id=$1",
      [hostId]
    );
    return result.rows[0] ? hostRowSchema.parse(result.rows[0]) : null;
  }

  async reserveHost(
    client: PoolClient,
    input: {
      accountId: string;
      hostId: string;
      label: string;
      publicKey: HostPublicKey;
      ingressProvider?: "frp" | "cloudflare";
      ready?: boolean;
    }
  ): Promise<string> {
    if (input.ingressProvider === "cloudflare") {
      await client.query("SELECT pg_advisory_xact_lock(17475, 3)");
      const count = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM relay_hosts WHERE ingress_provider='cloudflare'"
      );
      if ((count.rows[0]?.count ?? 0) >= this.#maxCloudflareTunnels) {
        throw new RelayRegistryError("capacity");
      }
    }
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [input.accountId]
    );
    const count = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM relay_hosts WHERE account_id=$1 AND NOT revoked",
      [input.accountId]
    );
    if ((count.rows[0]?.count ?? 0) >= this.#maxHostsPerAccount) {
      throw new RelayRegistryError("host_limit");
    }
    const hostname = `h-${input.hostId.replaceAll("-", "")}.${this.#hostsDomain}`;
    const inserted = await client.query(
      "INSERT INTO relay_hosts(host_id,account_id,label,public_key,hostname,ingress_provider,ready) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING host_id",
      [
        input.hostId,
        input.accountId,
        input.label,
        JSON.stringify(hostPublicKeySchema.parse(input.publicKey)),
        hostname,
        input.ingressProvider ?? "frp",
        input.ready ?? true,
      ]
    );
    if (inserted.rowCount !== 1) {
      throw new RelayRegistryError("host_conflict");
    }
    return hostname;
  }

  async attachClient(
    client: PoolClient,
    hostId: string,
    clientId: string
  ): Promise<void> {
    const result = await client.query(
      "UPDATE relay_hosts SET client_id=$2 WHERE host_id=$1 AND client_id IS NULL AND NOT revoked",
      [hostId, clientId]
    );
    if (result.rowCount !== 1) {
      throw new RelayRegistryError("host_conflict");
    }
  }

  async revokeHost(
    accountId: string,
    hostId: string
  ): Promise<{ hostname: string; ingressProvider: "frp" | "cloudflare" }> {
    return await this.transaction(async (client) => {
      const result = await client.query(
        'UPDATE relay_hosts SET revoked=TRUE,ready=FALSE WHERE host_id=$1 AND account_id=$2 RETURNING hostname,ingress_provider AS "ingressProvider"',
        [hostId, accountId]
      );
      const host = z
        .object({
          hostname: z.string(),
          ingressProvider: z.enum(["frp", "cloudflare"]),
        })
        .safeParse(result.rows[0]);
      if (!host.success) {
        throw new RelayRegistryError("host_not_found");
      }
      await client.query("DELETE FROM relay_connections WHERE host_id=$1", [
        hostId,
      ]);
      await client.query(
        "UPDATE relay_enrollments SET status='cancelled',credential_envelope=NULL WHERE host_id=$1 AND status IN ('pending','provisioning','approved','complete')",
        [hostId]
      );
      return host.data;
    });
  }

  async forgetRevokedHost(accountId: string, hostId: string): Promise<void> {
    await this.transaction(async (client) => {
      const removed = await client.query(
        "DELETE FROM relay_hosts WHERE host_id=$1 AND account_id=$2 AND revoked",
        [hostId, accountId]
      );
      if (removed.rowCount === 1) {
        await client.query(
          "DELETE FROM relay_enrollments WHERE host_id=$1 AND status='cancelled' AND NOT provisioning_failed",
          [hostId]
        );
      }
    });
  }

  async admit(hostId: string, runId: string): Promise<void> {
    await this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(17475, 1)");
      await client.query(
        "DELETE FROM relay_connections WHERE last_seen < now() - interval '45 seconds'"
      );
      const host = await client.query(
        "SELECT host_id FROM relay_hosts WHERE host_id=$1 AND NOT revoked AND ready AND client_id IS NOT NULL FOR UPDATE",
        [hostId]
      );
      if (host.rowCount !== 1) {
        throw new RelayRegistryError("host_not_found");
      }
      const prior = await client.query(
        "SELECT 1 FROM relay_connections WHERE host_id=$1",
        [hostId]
      );
      if (prior.rowCount) {
        throw new RelayRegistryError("host_conflict");
      }
      const count = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM relay_connections"
      );
      if ((count.rows[0]?.count ?? 0) >= this.#maxOnlineHosts) {
        throw new RelayRegistryError("capacity");
      }
      await client.query(
        "INSERT INTO relay_connections(host_id,run_id) VALUES ($1,$2)",
        [hostId, runId]
      );
    });
  }

  async connection(runId: string, touch = false): Promise<TunnelHost | null> {
    const result = await this.pool.query(
      `SELECT h.* FROM relay_connections c JOIN relay_hosts h USING(host_id)
      WHERE c.run_id=$1 AND NOT h.revoked AND h.ready AND c.last_seen > now() - interval '45 seconds'`,
      [runId]
    );
    const raw = result.rows[0];
    if (!raw) {
      return null;
    }
    const host = hostRowSchema.parse(raw);
    if (!host.client_id) {
      return null;
    }
    if (touch) {
      await this.pool.query(
        "UPDATE relay_connections SET last_seen=now() WHERE run_id=$1",
        [runId]
      );
    }
    return {
      hostId: host.host_id,
      hostname: host.hostname,
      clientId: host.client_id,
      revoked: host.revoked,
    };
  }
}

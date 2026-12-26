import { createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import {
  hostPublicKeySchema,
  normalizeRelayPairingManualCode,
  relayHostPairingCompleteSchema,
  relayHostPairingHandoffSchema,
  relayHostProofMessage,
  relayHostProofRequestSchema,
  relayPairingClaimRequestSchema,
  relayPairingContinuationInputSchema,
  relayPairingIntentPayloadSchema,
} from "@chorus/contracts";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { RelayConfig } from "../config/relay-config";
import { RELAY_RATE_POLICIES } from "../rate-limit/policies";
import type { SharedRelayRateLimiter } from "../rate-limit/shared";
import { type RelayRegistry, RelayRegistryError } from "../registry/service";

const pairingIntentRowSchema = z.object({
  accountId: z.string().min(1),
  claimExpiresAt: z.date().nullable(),
  claimContinuationDigest: z.string().nullable(),
  completedDeviceId: z.string().nullable(),
  handoffDigest: z.string().nullable(),
  hostname: z.string(),
  hostId: z.uuid(),
  intentId: z.uuid(),
  label: z.string().min(1).max(80),
  manualDigest: z.string(),
  qrDigest: z.string(),
  state: z.enum(["pending", "claimed", "complete", "cancelled"]),
});

const hostOwnerRowSchema = z.object({
  accountId: z.string().min(1),
  publicKey: hostPublicKeySchema,
});

const COMPLETED_HANDOFF_ACTIVE_SQL =
  "claim_expires_at + INTERVAL '8 minutes' > now()";
const HANDOFF_TTL_MS = 120_000;
const CONTINUATION_TTL_MS = 300_000;
const HOST_PROOF_WINDOW_MS = 60_000;

function parseProofPayload<S extends z.ZodType>(
  payload: string,
  schema: S
): z.infer<S> {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    throw new RelayPairingError();
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new RelayPairingError();
  }
  return parsed.data;
}

type PairingErrorCode = "invalid";

export class RelayPairingError extends Error {
  readonly code: PairingErrorCode;

  constructor(code: PairingErrorCode = "invalid") {
    super(code);
    this.name = "RelayPairingError";
    this.code = code;
  }
}

export class RelayPairingRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("rate_limited");
    this.name = "RelayPairingRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface RelayPairingOptions {
  config: RelayConfig;
  now?: () => number;
  registry: RelayRegistry;
  sharedRateLimiter: SharedRelayRateLimiter;
}

export class RelayPairing {
  readonly #config: RelayConfig;
  readonly #registry: RelayRegistry;
  readonly #sharedRateLimiter: SharedRelayRateLimiter;
  readonly #now: () => number;

  constructor(options: RelayPairingOptions) {
    this.#config = options.config;
    this.#registry = options.registry;
    this.#sharedRateLimiter = options.sharedRateLimiter;
    this.#now = options.now ?? Date.now;
  }

  async recordPresence(input: unknown) {
    const proof = relayHostProofRequestSchema.parse(input);
    const { paused, ready } = parseProofPayload(
      proof.payload,
      z.strictObject({
        ready: z.boolean().default(true),
        paused: z.boolean().default(false),
      })
    );
    const availability = ready ? "connected" : "offline";
    const host = await this.#verifiedHost(proof, "POST", "/v1/hosts/presence");
    await this.#consume(RELAY_RATE_POLICIES.presenceHost, proof.hostId);
    await this.#registry.transaction(async (client) => {
      const hostState = await this.#lockHost(
        client,
        proof.hostId,
        host.accountId,
        "presence"
      );
      await this.#recordNonce(client, proof);
      const updated = await client.query(
        `UPDATE relay_hosts SET cloudflare_seen_at=CASE WHEN $2 THEN now() ELSE cloudflare_seen_at END,
           cloudflare_status=$3
         WHERE host_id=$1 AND ingress_provider='cloudflare'`,
        [proof.hostId, ready && !paused, paused ? "paused" : availability]
      );
      if (updated.rowCount !== 1) {
        throw new RelayPairingError();
      }
      if (paused || hostState.paused) {
        await this.#cancelActiveIntents(client, proof.hostId);
      }
    });
    return { accepted: true as const };
  }

  async createIntent(input: unknown): Promise<{ expiresAt: number }> {
    const proof = relayHostProofRequestSchema.parse(input);
    const payload = parseProofPayload(
      proof.payload,
      relayPairingIntentPayloadSchema
    );
    const host = await this.#verifiedHost(proof, "POST", "/v1/hosts/pairing");
    await this.#consume(RELAY_RATE_POLICIES.pairingCreateHost, proof.hostId);
    await this.#consume(
      RELAY_RATE_POLICIES.pairingCreateAccount,
      host.accountId
    );

    return await this.#registry.transaction(async (client) => {
      await this.#lockHost(client, proof.hostId, host.accountId);
      await this.#recordNonce(client, proof);

      const qrDigest = this.#digest("qr", payload.qrSecret);
      const manualDigest = this.#digest(
        "manual",
        normalizeRelayPairingManualCode(payload.manualCode)
      );
      const existing = await client.query<{
        expiresAt: Date;
        manualDigest: string;
        qrDigest: string;
        state: string;
      }>(
        `SELECT expires_at AS "expiresAt",manual_digest AS "manualDigest",
                qr_digest AS "qrDigest",state
         FROM relay_pairing_intents WHERE intent_id=$1 AND host_id=$2 FOR UPDATE`,
        [payload.intentId, proof.hostId]
      );
      const prior = existing.rows[0];
      if (prior) {
        if (
          prior.manualDigest !== manualDigest ||
          prior.qrDigest !== qrDigest ||
          prior.state !== "pending" ||
          prior.expiresAt.getTime() <= this.#now()
        ) {
          throw new RelayPairingError();
        }
        return { expiresAt: prior.expiresAt.getTime() };
      }

      await client.query(
        `WITH expired AS (
           SELECT intent_id FROM relay_pairing_intents
           WHERE expires_at <= now()
             AND NOT (state='claimed' AND claim_expires_at > now())
             AND NOT (state='complete' AND ${COMPLETED_HANDOFF_ACTIVE_SQL})
           ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED
         )
         DELETE FROM relay_pairing_intents AS intent
         USING expired WHERE intent.intent_id=expired.intent_id`
      );
      await this.#cancelActiveIntents(client, proof.hostId);
      const expiry = new Date(this.#now() + CONTINUATION_TTL_MS);
      const result = await client.query<{ expiresAt: Date }>(
        `INSERT INTO relay_pairing_intents
           (intent_id,host_id,qr_digest,manual_digest,state,expires_at)
         VALUES ($1,$2,$3,$4,'pending',$5)
         RETURNING expires_at AS "expiresAt"`,
        [payload.intentId, proof.hostId, qrDigest, manualDigest, expiry]
      );
      const expiresAt = result.rows[0]?.expiresAt;
      if (!expiresAt) {
        throw new RelayRegistryError("invalid_enrollment");
      }
      return { expiresAt: expiresAt.getTime() };
    });
  }

  async createContinuation(input: unknown, source: string) {
    const request = relayPairingContinuationInputSchema.parse(input);
    await this.#consume(RELAY_RATE_POLICIES.pairingContinuationSource, source);
    const suppliedSecret =
      request.method === "qr"
        ? request.secret
        : normalizeRelayPairingManualCode(request.code);
    const secretDigest = this.#digest(request.method, suppliedSecret);
    const continuation = randomBytes(32).toString("hex");
    const continuationDigest = this.#digest("continuation", continuation);
    const expiresAt = new Date(this.#now() + CONTINUATION_TTL_MS);

    await this.#registry.transaction(async (client) => {
      await client.query(
        `WITH expired AS (
           SELECT continuation_digest FROM relay_pairing_continuations
           WHERE expires_at <= now() ORDER BY expires_at LIMIT 500
         )
         DELETE FROM relay_pairing_continuations AS continuation
         USING expired
         WHERE continuation.continuation_digest=expired.continuation_digest`
      );
      await client.query(
        `INSERT INTO relay_pairing_continuations
           (continuation_digest,secret_digest,expires_at)
         VALUES ($1,$2,$3)`,
        [continuationDigest, secretDigest, expiresAt]
      );
    });

    return { continuation, expiresAt: expiresAt.getTime() };
  }

  async claim(input: unknown, accountId: string) {
    const request = relayPairingClaimRequestSchema.parse(input);
    await this.#consume(RELAY_RATE_POLICIES.pairingClaimAccount, accountId);
    const continuationDigest = this.#digest(
      "continuation",
      request.continuation
    );
    const candidate = await this.#registry.pool.query<{
      accountId: string;
      hostId: string;
      intentId: string;
    }>(
      `SELECT h.account_id AS "accountId",h.host_id AS "hostId",i.intent_id AS "intentId"
       FROM relay_pairing_continuations c
       JOIN relay_pairing_intents i
         ON i.qr_digest=c.secret_digest OR i.manual_digest=c.secret_digest
       JOIN relay_hosts h USING(host_id)
       WHERE c.continuation_digest=$1 AND c.expires_at > now()
         AND ((i.state='pending' AND i.expires_at > now())
           OR (i.state='claimed' AND i.claim_expires_at > now())
           OR (i.state='complete' AND i.claim_continuation_digest=c.continuation_digest))
         AND h.ready AND NOT h.revoked
       LIMIT 1`,
      [continuationDigest]
    );
    const candidateRow = candidate.rows[0];
    if (!candidateRow || candidateRow.accountId !== accountId) {
      throw new RelayPairingError();
    }
    await this.#consume(
      RELAY_RATE_POLICIES.pairingClaimIntent,
      `${accountId}:${candidateRow.intentId}`
    );

    return await this.#registry.transaction(async (client) => {
      const continuation = await client.query<{ secretDigest: string }>(
        `SELECT secret_digest AS "secretDigest"
         FROM relay_pairing_continuations
         WHERE continuation_digest=$1 AND expires_at > now()
         FOR UPDATE`,
        [continuationDigest]
      );
      const secretDigest = continuation.rows[0]?.secretDigest;
      if (!secretDigest) {
        throw new RelayPairingError();
      }
      // Lock the host before the intent, as pause and code replacement do.
      await this.#lockHost(client, candidateRow.hostId, accountId);
      const found = await client.query(
        `SELECT h.account_id AS "accountId",h.hostname,i.claim_expires_at AS "claimExpiresAt",
                i.claim_continuation_digest AS "claimContinuationDigest",
                i.completed_device_id AS "completedDeviceId",i.handoff_digest AS "handoffDigest",
                h.host_id AS "hostId",i.intent_id AS "intentId",h.label,i.manual_digest AS "manualDigest",
                i.qr_digest AS "qrDigest",i.state
         FROM relay_pairing_intents i JOIN relay_hosts h USING(host_id)
         WHERE (i.qr_digest=$1 OR i.manual_digest=$1)
           AND ((i.state='pending' AND i.expires_at > now())
             OR (i.state='claimed' AND i.claim_expires_at > now())
             OR (i.state='complete' AND i.claim_continuation_digest=$2))
           AND h.host_id=$3 AND i.intent_id=$4
         FOR UPDATE OF i`,
        [
          secretDigest,
          continuationDigest,
          candidateRow.hostId,
          candidateRow.intentId,
        ]
      );
      const intent = pairingIntentRowSchema.safeParse(found.rows[0]);
      if (!intent.success || intent.data.accountId !== accountId) {
        throw new RelayPairingError();
      }
      if (intent.data.state === "pending") {
        const handoff = this.#handoff(intent.data.intentId, continuationDigest);
        const handoffDigest = this.#digest("handoff", handoff);
        const result = await client.query<{ expiresAt: Date }>(
          `UPDATE relay_pairing_intents
           SET state='claimed',claim_continuation_digest=$2,handoff_digest=$3,
               claim_expires_at=now()+($4::double precision * INTERVAL '1 millisecond')
           WHERE intent_id=$1 AND state='pending'
           RETURNING claim_expires_at AS "expiresAt"`,
          [
            intent.data.intentId,
            continuationDigest,
            handoffDigest,
            HANDOFF_TTL_MS,
          ]
        );
        const expiresAt = result.rows[0]?.expiresAt;
        if (!expiresAt) {
          throw new RelayPairingError();
        }
        await client.query(
          `UPDATE relay_pairing_continuations
           SET expires_at=GREATEST(expires_at,$2)
           WHERE continuation_digest=$1`,
          [continuationDigest, new Date(expiresAt.getTime() + 10_000)]
        );
        return this.#claimResponse(intent.data, handoff, expiresAt.getTime());
      }
      const completed = intent.data.state === "complete";
      if (
        (intent.data.state !== "claimed" && !completed) ||
        intent.data.claimContinuationDigest !== continuationDigest ||
        !intent.data.claimExpiresAt ||
        (!completed && intent.data.claimExpiresAt.getTime() <= this.#now())
      ) {
        throw new RelayPairingError();
      }
      const handoff = this.#handoff(intent.data.intentId, continuationDigest);
      return this.#claimResponse(
        intent.data,
        handoff,
        intent.data.claimExpiresAt.getTime()
      );
    });
  }

  async verifyHandoff(input: unknown) {
    const proof = relayHostProofRequestSchema.parse(input);
    const payload = parseProofPayload(
      proof.payload,
      relayHostPairingHandoffSchema
    );
    const host = await this.#verifiedHost(
      proof,
      "POST",
      "/v1/hosts/pairing/verify"
    );
    await this.#consume(RELAY_RATE_POLICIES.pairingHandoffHost, proof.hostId);
    const browserDigest = this.#digest("host-browser", payload.browserAttempt);

    return await this.#registry.transaction(async (client) => {
      await this.#lockHost(client, proof.hostId, host.accountId);
      await this.#recordNonce(client, proof);
      const result = await client.query<{ expiresAt: Date }>(
        `UPDATE relay_pairing_intents
         SET host_browser_digest=COALESCE(host_browser_digest,$3)
         WHERE intent_id=$1 AND host_id=$2 AND state='claimed'
           AND handoff_digest=$4 AND claim_expires_at > now()
           AND (host_browser_digest IS NULL OR host_browser_digest=$3)
         RETURNING claim_expires_at AS "expiresAt",state`,
        [
          payload.intentId,
          proof.hostId,
          browserDigest,
          this.#digest("handoff", payload.handoff),
        ]
      );
      const expiresAt = result.rows[0]?.expiresAt;
      if (!expiresAt) {
        const completed = await client.query<{ expiresAt: Date }>(
          `SELECT claim_expires_at AS "expiresAt"
           FROM relay_pairing_intents
           WHERE intent_id=$1 AND host_id=$2 AND state='complete'
             AND ${COMPLETED_HANDOFF_ACTIVE_SQL}
             AND handoff_digest=$3 AND host_browser_digest=$4`,
          [
            payload.intentId,
            proof.hostId,
            this.#digest("handoff", payload.handoff),
            browserDigest,
          ]
        );
        const completedExpiresAt = completed.rows[0]?.expiresAt;
        if (!completedExpiresAt) {
          throw new RelayPairingError();
        }
        return {
          complete: true,
          expiresAt: completedExpiresAt.getTime(),
          intentId: payload.intentId,
        };
      }
      return {
        complete: false,
        expiresAt: expiresAt.getTime(),
        intentId: payload.intentId,
      };
    });
  }

  async completeHandoff(input: unknown) {
    const proof = relayHostProofRequestSchema.parse(input);
    const payload = parseProofPayload(
      proof.payload,
      relayHostPairingCompleteSchema
    );
    const host = await this.#verifiedHost(
      proof,
      "POST",
      "/v1/hosts/pairing/complete"
    );
    await this.#consume(RELAY_RATE_POLICIES.pairingHandoffHost, proof.hostId);
    const browserDigest = this.#digest("host-browser", payload.browserAttempt);
    const handoffDigest = this.#digest("handoff", payload.handoff);

    return await this.#registry.transaction(async (client) => {
      await this.#lockHost(client, proof.hostId, host.accountId);
      await this.#recordNonce(client, proof);
      const result = await client.query(
        `UPDATE relay_pairing_intents
         SET state='complete',completed_device_id=$5
         WHERE intent_id=$1 AND host_id=$2 AND handoff_digest=$3
           AND host_browser_digest=$4
           AND ((state='claimed' AND claim_expires_at > now())
             OR (state='complete' AND completed_device_id=$5
               AND ${COMPLETED_HANDOFF_ACTIVE_SQL}))
         RETURNING intent_id`,
        [
          payload.intentId,
          proof.hostId,
          handoffDigest,
          browserDigest,
          payload.deviceId,
        ]
      );
      if (result.rowCount !== 1) {
        throw new RelayPairingError();
      }
      return { complete: true as const };
    });
  }

  async #verifiedHost(
    proof: z.infer<typeof relayHostProofRequestSchema>,
    method: string,
    path: string
  ) {
    if (Math.abs(this.#now() - proof.timestamp) > HOST_PROOF_WINDOW_MS) {
      throw new RelayPairingError();
    }
    const result = await this.#registry.pool.query(
      `SELECT account_id AS "accountId",public_key AS "publicKey"
       FROM relay_hosts WHERE host_id=$1 AND NOT revoked AND ready`,
      [proof.hostId]
    );
    const host = hostOwnerRowSchema.safeParse(result.rows[0]);
    if (!host.success) {
      throw new RelayPairingError();
    }
    const message = Buffer.from(relayHostProofMessage(proof, method, path));
    let valid = false;
    try {
      valid = verify(
        "sha256",
        message,
        {
          dsaEncoding: "ieee-p1363",
          key: createPublicKey({ format: "jwk", key: host.data.publicKey }),
        },
        Buffer.from(proof.signature, "base64url")
      );
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new RelayPairingError();
    }
    return host.data;
  }

  async #cancelActiveIntents(client: PoolClient, hostId: string) {
    await client.query(
      "UPDATE relay_pairing_intents SET state='cancelled' WHERE host_id=$1 AND state IN ('pending','claimed')",
      [hostId]
    );
  }

  async #lockHost(
    client: PoolClient,
    hostId: string,
    accountId: string,
    operation: "pairing" | "presence" = "pairing"
  ) {
    const current = await client.query<{ paused: boolean }>(
      `SELECT cloudflare_status IS NOT DISTINCT FROM 'paused' AS paused FROM relay_hosts
       WHERE host_id=$1 AND account_id=$2 AND ready AND NOT revoked FOR UPDATE`,
      [hostId, accountId]
    );
    const host = current.rows[0];
    if (!host || (host.paused && operation !== "presence")) {
      throw new RelayPairingError();
    }
    return host;
  }

  async #recordNonce(
    client: PoolClient,
    proof: z.infer<typeof relayHostProofRequestSchema>
  ): Promise<void> {
    const nonceDigest = this.#digest("host-nonce", proof.nonce);
    await client.query(
      "DELETE FROM relay_host_proof_nonces WHERE expires_at <= now()"
    );
    const result = await client.query(
      `INSERT INTO relay_host_proof_nonces(host_id,nonce_digest,expires_at)
       VALUES ($1,$2,now()+INTERVAL '2 minutes')
       ON CONFLICT DO NOTHING RETURNING host_id`,
      [proof.hostId, nonceDigest]
    );
    if (result.rowCount !== 1) {
      throw new RelayPairingError();
    }
  }

  #claimResponse(
    intent: z.infer<typeof pairingIntentRowSchema>,
    handoff: string,
    expiresAt: number
  ) {
    const origin = `https://${intent.hostname}`;
    return {
      complete: intent.state === "complete",
      expiresAt,
      handoff,
      handoffUrl: `${origin}/auth/pairing#${intent.intentId}.${handoff}`,
      hostId: intent.hostId,
      intentId: intent.intentId,
      label: intent.label,
    };
  }

  #handoff(intentId: string, continuationDigest: string): string {
    return createHmac("sha256", this.#config.authSecret)
      .update("chorus:pairing-handoff:v1\0")
      .update(intentId)
      .update("\0")
      .update(continuationDigest)
      .digest("hex");
  }

  #digest(kind: string, value: string): string {
    return createHmac("sha256", this.#config.authSecret)
      .update(`chorus:pairing:${kind}:v1\0`)
      .update(value)
      .digest("hex");
  }

  async #consume(
    policy: (typeof RELAY_RATE_POLICIES)[keyof typeof RELAY_RATE_POLICIES],
    principal: string
  ): Promise<void> {
    const result = await this.#sharedRateLimiter.consume(policy, principal);
    if (!result.allowed) {
      throw new RelayPairingRateLimitError(result.retryAfterSeconds);
    }
  }
}

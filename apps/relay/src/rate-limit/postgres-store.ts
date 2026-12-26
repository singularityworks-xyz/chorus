import type { Pool } from "pg";
import type {
  RelayRateBucketStore,
  RelayRateDecision,
  RelayRatePolicy,
} from "./policies";

const PRUNE_EVERY = 200;

export class PostgresRelayRateBucketStore implements RelayRateBucketStore {
  readonly #pool: Pick<Pool, "query">;
  #operations = 0;

  constructor(pool: Pick<Pool, "query">) {
    this.#pool = pool;
  }

  async consume(
    key: string,
    policy: RelayRatePolicy
  ): Promise<RelayRateDecision> {
    const replenished = `LEAST($2::double precision,
      GREATEST(0::double precision, bucket.tokens) +
      GREATEST(0::double precision,
        EXTRACT(EPOCH FROM (statement_timestamp() - bucket.updated_at)) * 1000
      ) * $2::double precision / $3::double precision)`;
    const result = await this.#pool.query(
      `INSERT INTO relay_rate_limit_buckets AS bucket
        (bucket_key, tokens, updated_at, expires_at)
       SELECT
         $1,
         $2::double precision - 1,
         statement_timestamp(),
         statement_timestamp() + ($3::double precision * 3 * INTERVAL '1 millisecond')
       WHERE NOT EXISTS (
         SELECT 1 FROM relay_rate_limit_buckets AS bucket
         WHERE bucket.bucket_key=$1 AND (${replenished}) < 1
       )
       ON CONFLICT (bucket_key) DO UPDATE SET
         tokens = (${replenished}) - 1,
         updated_at = GREATEST(bucket.updated_at, statement_timestamp()),
         expires_at = GREATEST(bucket.expires_at, statement_timestamp() + ($3::double precision * 3 * INTERVAL '1 millisecond'))
       WHERE (${replenished}) >= 1
       RETURNING bucket_key`,
      [key, policy.capacity, policy.refillIntervalMs]
    );
    await this.#pruneIfNeeded();
    const allowed = result.rowCount === 1;
    return {
      allowed,
      retryAfterSeconds: allowed
        ? 0
        : Math.max(
            1,
            Math.ceil(policy.refillIntervalMs / policy.capacity / 1000)
          ),
    };
  }

  async #pruneIfNeeded(): Promise<void> {
    this.#operations += 1;
    if (this.#operations < PRUNE_EVERY) {
      return;
    }
    this.#operations = 0;
    await this.#pool
      .query(
        `WITH expired AS (
           SELECT bucket_key
           FROM relay_rate_limit_buckets
           WHERE expires_at <= statement_timestamp()
           ORDER BY expires_at
           LIMIT 500
           FOR UPDATE SKIP LOCKED
         )
         DELETE FROM relay_rate_limit_buckets AS bucket
         USING expired
         WHERE bucket.bucket_key = expired.bucket_key`
      )
      .catch(() => undefined);
  }
}

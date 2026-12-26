import type { PoolClient } from "pg";

// A database-wide constant. All relay versions taking shared quota locks
// must use the same lane count and keys, independent of local pool sizes.
const LANES = 8;

async function remaining(client: PoolClient, limit: number) {
  const result = await client.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM relay_hosts WHERE ingress_provider='cloudflare'"
  );
  return limit - result.rows[0].count;
}

/** Called once per reservation transaction, before the per-account lock. */
export async function hasTunnelCapacity(
  client: PoolClient,
  hostId: string,
  limit: number
) {
  if (limit >= LANES) {
    await client.query("SAVEPOINT tunnel_quota");
    await client.query(
      `WITH shared_quota AS MATERIALIZED (
         SELECT pg_advisory_xact_lock_shared(17475, 3)
       )
       SELECT pg_advisory_xact_lock(17476, (abs(hashtext($1)::bigint) % $2)::int)
       FROM shared_quota`,
      [hostId, LANES]
    );
    // READ COMMITTED gives this separate statement a post-lock snapshot.
    // At most seven other lanes can have uncommitted reservations. After
    // a lane commits, the next holder must see that reservation.
    if ((await remaining(client, limit)) >= LANES) {
      return true;
    }
    // Drop BOTH locks before requesting exclusive access. Upgrading the
    // shared lock in place would deadlock with other near-capacity writers.
    await client.query("ROLLBACK TO SAVEPOINT tunnel_quota");
  }

  // This is also the lock taken by older relay versions.
  await client.query("SELECT pg_advisory_xact_lock(17475, 3)");
  return (await remaining(client, limit)) > 0;
}

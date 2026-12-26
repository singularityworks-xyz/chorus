import type { Pool } from "pg";

export async function tryWithHostLock(
  pool: Pool,
  hostId: string,
  work: () => Promise<void>
) {
  const lock = await pool.connect();
  const key = [`chorus-cloudflare-host:${hostId}`];
  let discard = true;
  try {
    const result = await lock.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired",
      key
    );
    if (!result.rows[0]?.acquired) {
      discard = false;
      return;
    }
    try {
      await work();
    } finally {
      await lock.query(
        "SELECT pg_advisory_unlock(hashtextextended($1,0))",
        key
      );
      discard = false;
    }
  } finally {
    lock.release(discard);
  }
}

import type { DbClient, Pool } from './pool.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function inTransaction<T>(pool: Pool, setup: (c: DbClient) => Promise<void>, fn: (c: DbClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await setup(client);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Run `fn` in a transaction as the Postgres role `authenticated` with the caller's JWT
 * claims set, exactly as Supabase does. Row Level Security therefore enforces tenant
 * isolation inside the database: even a buggy query cannot read another user's rows.
 * Use this for every request-scoped read or write.
 */
export function withUser<T>(pool: Pool, userId: string, fn: (c: DbClient) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(userId)) throw new Error('withUser requires a UUID user id');
  return inTransaction(
    pool,
    async (c) => {
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: 'authenticated' }),
      ]);
      await c.query('set local role authenticated');
    },
    fn,
  );
}

/**
 * Run `fn` as `service_role` (bypasses RLS). Reserved for background workers
 * (ingestion, deletion). Every query inside MUST filter by owner_id explicitly.
 */
export function withService<T>(pool: Pool, fn: (c: DbClient) => Promise<T>): Promise<T> {
  return inTransaction(
    pool,
    async (c) => {
      await c.query(`select set_config('request.jwt.claims', '', true)`);
      await c.query('set local role service_role');
    },
    fn,
  );
}

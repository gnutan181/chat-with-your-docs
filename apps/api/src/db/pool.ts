import pg from 'pg';

export type Pool = pg.Pool;
export type DbClient = pg.PoolClient;

export function createPool(connectionString: string, ssl = false): pg.Pool {
  return new pg.Pool({
    connectionString,
    ssl: ssl ? { rejectUnauthorized: false } : undefined,
    max: 10,
    idleTimeoutMillis: 30_000,
  });
}

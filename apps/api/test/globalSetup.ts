import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export const TEST_DB = 'virallens_test';

/**
 * Creates a fresh database, applies the local Supabase shim and then every migration in
 * supabase/migrations exactly as they would run against a real project.
 */
export default async function setup() {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (err) {
    throw new Error(
      `Cannot reach the local test Postgres at ${adminUrl}. Run "npm run db:test" first.\n${String(err)}`,
    );
  }
  await admin.query(`drop database if exists ${TEST_DB} with (force)`);
  await admin.query(`create database ${TEST_DB}`);
  await admin.end();

  const url = new URL(adminUrl);
  url.pathname = `/${TEST_DB}`;
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  await db.query(readFileSync(`${root}scripts/sql/supabase-shim.sql`, 'utf8'));
  const dir = `${root}supabase/migrations`;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    try {
      await db.query(readFileSync(`${dir}/${file}`, 'utf8'));
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${String(err)}`);
    }
  }
  await db.end();
  process.env.TEST_DATABASE_URL = url.toString();
}

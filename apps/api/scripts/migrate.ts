/**
 * Applies supabase/migrations/*.sql in order, once each, tracking them in the private
 * schema `virallens_meta` (not exposed by Supabase's REST API).
 *
 *   DATABASE_URL=... npx tsx scripts/migrate.ts                 # real Supabase project
 *   DATABASE_URL=... npx tsx scripts/migrate.ts --local-shim    # local Postgres only
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const withShim = process.argv.includes('--local-shim');
if (withShim && /supabase\.(co|com)/.test(url)) {
  console.error('Refusing to apply the local Supabase shim to a real Supabase database.');
  process.exit(1);
}

const client = new pg.Client({
  connectionString: url,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
});
await client.connect();
try {
  if (withShim) await client.query(readFileSync(`${root}scripts/sql/supabase-shim.sql`, 'utf8'));
  await client.query(`create schema if not exists virallens_meta;
    revoke all on schema virallens_meta from public;
    create table if not exists virallens_meta.migrations (name text primary key, applied_at timestamptz not null default now());`);
  const applied = new Set((await client.query<{ name: string }>('select name from virallens_meta.migrations')).rows.map((r) => r.name));
  const dir = `${root}supabase/migrations`;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (applied.has(file)) continue;
    process.stdout.write(`applying ${file}… `);
    await client.query('begin');
    try {
      await client.query(readFileSync(`${dir}/${file}`, 'utf8'));
      await client.query('insert into virallens_meta.migrations (name) values ($1)', [file]);
      await client.query('commit');
      console.log('ok');
    } catch (err) {
      await client.query('rollback');
      console.log('FAILED');
      throw err;
    }
  }
  console.log('migrations up to date');
} finally {
  await client.end();
}

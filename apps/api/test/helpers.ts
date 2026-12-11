import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { createPool, type Pool } from '../src/db/pool.js';
import { withService } from '../src/db/tx.js';

export const SUPABASE_URL = 'http://supabase.test';
export const JWT_SECRET = 'test-secret-at-least-32-characters-long!!';

export function testDatabaseUrl() {
  const admin = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const url = new URL(admin);
  url.pathname = '/virallens_test';
  return url.toString();
}

export function testPool(): Pool {
  return createPool(testDatabaseUrl());
}

export async function createUser(pool: Pool, email?: string) {
  const id = randomUUID();
  await pool.query('insert into auth.users (id, email) values ($1, $2)', [id, email ?? `${id}@example.test`]);
  return { id, email: email ?? `${id}@example.test` };
}

export async function signToken(
  sub: string,
  opts: { secret?: string; expiresIn?: string; issuer?: string; audience?: string; role?: string } = {},
) {
  return new SignJWT({ role: opts.role ?? 'authenticated', email: `${sub}@example.test` })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setIssuer(opts.issuer ?? `${SUPABASE_URL}/auth/v1`)
    .setAudience(opts.audience ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '1h')
    .sign(new TextEncoder().encode(opts.secret ?? JWT_SECRET));
}

/** Deterministic unit vector for tests (dimension 768). */
export function vec(seed: number, dims = 768): string {
  const v = Array.from({ length: dims }, (_, i) => Math.sin(seed * 997 + i * 13.37));
  const norm = Math.hypot(...v);
  return `[${v.map((x) => (x / norm).toFixed(6)).join(',')}]`;
}

/** Inserts a document with one READY, ACTIVE version holding the given chunk texts. */
export async function seedReadyDocument(
  pool: Pool,
  ownerId: string,
  opts: { title?: string; chunks?: string[]; embeddingSeed?: number } = {},
) {
  return withService(pool, async (c) => {
    const doc = await c.query<{ id: string }>(
      'insert into app.documents (owner_id, title) values ($1, $2) returning id',
      [ownerId, opts.title ?? 'Doc'],
    );
    const documentId = doc.rows[0]!.id;
    const versionId = await addVersion(c, ownerId, documentId);
    await c.query(`update app.document_versions set status = 'processing' where id = $1`, [versionId]);
    const chunks = opts.chunks ?? ['Default chunk content'];
    for (const [i, content] of chunks.entries()) {
      await c.query(
        `insert into app.chunks (version_id, document_id, owner_id, chunk_index, page_start, page_end, kind, content, embedding)
         values ($1, $2, $3, $4, $5, $5, 'text', $6, $7)`,
        [versionId, documentId, ownerId, i, i + 1, content, vec((opts.embeddingSeed ?? 1) + i)],
      );
    }
    await c.query(`update app.document_versions set status = 'ready', ready_at = now() where id = $1`, [versionId]);
    await c.query('select app.activate_version($1)', [versionId]);
    return { documentId, versionId };
  });
}

export async function addVersion(
  c: { query: (q: string, p: unknown[]) => Promise<{ rows: { id: string }[] }> },
  ownerId: string,
  documentId: string,
) {
  const sha = randomUUID().replace(/-/g, '').padEnd(64, '0');
  const r = await c.query(
    `insert into app.document_versions (document_id, owner_id, version_no, storage_path, original_filename, byte_size, sha256)
     values ($1, $2, 0, $3, 'file.pdf', 100, $4) returning id`,
    [documentId, ownerId, `${ownerId}/${documentId}/${randomUUID()}.pdf`, sha],
  );
  return r.rows[0]!.id;
}

// ---------------------------------------------------------------------------
// App-level helpers
// ---------------------------------------------------------------------------
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createApp } from '../src/app.js';
import { createSupabaseVerifier } from '../src/auth/jwt.js';
import { extractiveGenerator, hashingEmbedder, localParser } from '../src/providers/local.js';
import { localStorage } from '../src/providers/storage.js';
import type { AppProviders } from '../src/providers/index.js';

export function testProviders(overrides: Partial<AppProviders> = {}): AppProviders {
  const storage = localStorage({
    dir: mkdtempSync(path.join(tmpdir(), 'virallens-test-')),
    publicBaseUrl: 'http://api.test',
    secret: 'test-file-secret',
  });
  return {
    mode: 'fake',
    parser: localParser(),
    embedder: hashingEmbedder(768),
    generator: extractiveGenerator(),
    storage,
    localStorage: storage,
    ...overrides,
  };
}

export function testApp(pool: Pool, providers: AppProviders = testProviders(), extra: { maxUploadBytes?: number } = {}) {
  return createApp({
    pool,
    providers,
    verifier: createSupabaseVerifier({ supabaseUrl: SUPABASE_URL, hsSecret: JWT_SECRET }),
    corsOrigin: 'http://localhost:3000',
    chatRateLimit: 10_000,
    uploadRateLimit: 10_000,
    maxUploadBytes: extra.maxUploadBytes,
    log: () => undefined,
  });
}

/** Builds a real PDF: one entry per page, each a list of text lines. */
export async function makePdf(pages: string[][]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = pdf.addPage([612, 792]);
    lines.forEach((line, i) => page.drawText(line, { x: 50, y: 740 - i * 18, size: 11, font }));
  }
  return Buffer.from(await pdf.save());
}

export async function authedUser(pool: Pool) {
  const user = await createUser(pool);
  return { ...user, auth: `Bearer ${await signToken(user.id)}` };
}

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withService, withUser } from '../src/db/tx.js';
import { addVersion, createUser, seedReadyDocument, testPool, vec } from './helpers.js';

/**
 * Tenant isolation is enforced by Postgres RLS, not just by application code.
 * These tests run real queries as the `authenticated` role with user B's claims and
 * prove that nothing of user A's is visible or modifiable, on every table.
 */
const pool = testPool();
let alice: { id: string };
let bob: { id: string };
let aliceDoc: { documentId: string; versionId: string };
let aliceConversation: string;

beforeAll(async () => {
  alice = await createUser(pool);
  bob = await createUser(pool);
  aliceDoc = await seedReadyDocument(pool, alice.id, { title: 'Alice secret contract', chunks: ['salary is 100k'] });
  aliceConversation = await withUser(pool, alice.id, async (c) => {
    const conv = await c.query<{ id: string }>(
      `insert into app.conversations (owner_id, title) values ($1, 'mine') returning id`,
      [alice.id],
    );
    await c.query(
      `insert into app.messages (conversation_id, owner_id, role, content) values ($1, $2, 'user', 'hello')`,
      [conv.rows[0]!.id, alice.id],
    );
    return conv.rows[0]!.id;
  });
});
afterAll(() => pool.end());

describe('RLS isolation between users', () => {
  it('owner can read their own rows in every table', async () => {
    await withUser(pool, alice.id, async (c) => {
      for (const table of ['documents', 'document_versions', 'chunks', 'conversations', 'messages']) {
        const r = await c.query(`select count(*)::int as n from app.${table}`);
        expect(r.rows[0].n, table).toBeGreaterThan(0);
      }
    });
  });

  it('another user sees zero rows in every table', async () => {
    await withUser(pool, bob.id, async (c) => {
      for (const table of ['documents', 'document_versions', 'chunks', 'conversations', 'messages', 'deletion_jobs']) {
        const r = await c.query(`select count(*)::int as n from app.${table}`);
        expect(r.rows[0].n, table).toBe(0);
      }
    });
  });

  it('another user cannot update or soft-delete the document (0 rows affected)', async () => {
    await withUser(pool, bob.id, async (c) => {
      const u = await c.query(`update app.documents set title = 'pwned' where id = $1`, [aliceDoc.documentId]);
      expect(u.rowCount).toBe(0);
      const d = await c.query(`update app.documents set deleted_at = now() where id = $1`, [aliceDoc.documentId]);
      expect(d.rowCount).toBe(0);
    });
    const r = await pool.query('select title, deleted_at from app.documents where id = $1', [aliceDoc.documentId]);
    expect(r.rows[0]).toMatchObject({ title: 'Alice secret contract', deleted_at: null });
  });

  it('another user cannot attach a version, message or conversation to the owner data', async () => {
    await expect(
      withUser(pool, bob.id, (c) => addVersion(c, bob.id, aliceDoc.documentId)),
    ).rejects.toThrow(/foreign key/);
    await expect(
      withUser(pool, bob.id, (c) => addVersion(c, alice.id, aliceDoc.documentId)),
    ).rejects.toThrow(/row-level security/);
    await expect(
      withUser(pool, bob.id, (c) =>
        c.query(`insert into app.messages (conversation_id, owner_id, role, content) values ($1, $2, 'user', 'x')`, [
          aliceConversation,
          bob.id,
        ]),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(pool, bob.id, (c) =>
        c.query(`insert into app.documents (owner_id, title) values ($1, 'impersonated')`, [alice.id]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('another user cannot delete the conversation', async () => {
    await withUser(pool, bob.id, async (c) => {
      const r = await c.query('delete from app.conversations where id = $1', [aliceConversation]);
      expect(r.rowCount).toBe(0);
    });
  });

  it('anon role has no access to the app schema at all', async () => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('set local role anon');
      await expect(client.query('select * from app.documents')).rejects.toThrow(/permission denied/);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('storage policy confines reads to the caller folder', async () => {
    await withService(pool, (c) =>
      c.query(`insert into storage.objects (bucket_id, name) values ('documents', $1)`, [
        `${alice.id}/${aliceDoc.documentId}/v1.pdf`,
      ]),
    );
    const asBob = await withUser(pool, bob.id, (c) => c.query('select name from storage.objects'));
    expect(asBob.rowCount).toBe(0);
    const asAlice = await withUser(pool, alice.id, (c) => c.query('select name from storage.objects'));
    expect(asAlice.rowCount).toBe(1);
  });
});

describe('least privilege for authenticated users (even on their own rows)', () => {
  it('cannot point a document at a version directly', async () => {
    await expect(
      withUser(pool, alice.id, (c) =>
        c.query('update app.documents set active_version_id = null where id = $1', [aliceDoc.documentId]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('cannot call activate_version', async () => {
    await expect(
      withUser(pool, alice.id, (c) => c.query('select app.activate_version($1)', [aliceDoc.versionId])),
    ).rejects.toThrow(/permission denied/);
  });

  it('cannot insert a version that claims to be ready', async () => {
    await expect(
      withUser(pool, alice.id, (c) =>
        c.query(
          `insert into app.document_versions (document_id, owner_id, version_no, storage_path, original_filename, byte_size, sha256, status)
           values ($1, $2, 1, 'x', 'x.pdf', 1, $3, 'ready')`,
          [aliceDoc.documentId, alice.id, 'a'.repeat(64)],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('cannot write chunks or hard-delete documents', async () => {
    await expect(
      withUser(pool, alice.id, (c) =>
        c.query(
          `insert into app.chunks (version_id, document_id, owner_id, chunk_index, page_start, page_end, kind, content, embedding)
           values ($1, $2, $3, 99, 1, 1, 'text', 'injected', $4)`,
          [aliceDoc.versionId, aliceDoc.documentId, alice.id, vec(9)],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withUser(pool, alice.id, (c) => c.query('delete from app.documents where id = $1', [aliceDoc.documentId])),
    ).rejects.toThrow(/permission denied/);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withService, withUser } from '../src/db/tx.js';
import { addVersion, createUser, seedReadyDocument, testPool, vec } from './helpers.js';

const pool = testPool();
let owner: { id: string };

beforeAll(async () => {
  owner = await createUser(pool);
});
afterAll(() => pool.end());

async function makeReady(versionId: string, documentId: string, content = 'v content') {
  await withService(pool, async (c) => {
    await c.query(`update app.document_versions set status = 'processing' where id = $1`, [versionId]);
    await c.query(
      `insert into app.chunks (version_id, document_id, owner_id, chunk_index, page_start, page_end, kind, content, embedding)
       values ($1, $2, $3, 0, 1, 1, 'text', $4, $5)`,
      [versionId, documentId, owner.id, content, vec(3)],
    );
    await c.query(`update app.document_versions set status = 'ready', ready_at = now() where id = $1`, [versionId]);
  });
}

const activate = (versionId: string) =>
  withService(pool, async (c) => (await c.query('select app.activate_version($1) as ok', [versionId])).rows[0].ok);

const activeOf = async (documentId: string) =>
  (await pool.query('select active_version_id from app.documents where id = $1', [documentId])).rows[0]
    .active_version_id;

describe('immutable versions and atomic activation', () => {
  it('assigns sequential version numbers per document', async () => {
    const { documentId } = await seedReadyDocument(pool, owner.id);
    const v2 = await withUser(pool, owner.id, (c) => addVersion(c, owner.id, documentId));
    const v3 = await withUser(pool, owner.id, (c) => addVersion(c, owner.id, documentId));
    const r = await pool.query('select id, version_no from app.document_versions where id = any($1) order by version_no', [
      [v2, v3],
    ]);
    expect(r.rows.map((x) => x.version_no)).toEqual([2, 3]);
  });

  it('refuses to activate a version that is not ready', async () => {
    const { documentId, versionId: v1 } = await seedReadyDocument(pool, owner.id);
    const v2 = await withService(pool, (c) => addVersion(c, owner.id, documentId));
    await expect(activate(v2)).rejects.toThrow(/not ready/);
    expect(await activeOf(documentId)).toBe(v1);
  });

  it('activates a newer ready version and keeps the old one intact', async () => {
    const { documentId, versionId: v1 } = await seedReadyDocument(pool, owner.id);
    const v2 = await withService(pool, (c) => addVersion(c, owner.id, documentId));
    await makeReady(v2, documentId);
    expect(await activate(v2)).toBe(true);
    expect(await activeOf(documentId)).toBe(v2);
    const old = await pool.query('select status from app.document_versions where id = $1', [v1]);
    expect(old.rows[0].status).toBe('ready');
  });

  it('never rolls back to an older version when ingestion finishes out of order', async () => {
    const { documentId } = await seedReadyDocument(pool, owner.id);
    const v2 = await withService(pool, (c) => addVersion(c, owner.id, documentId));
    const v3 = await withService(pool, (c) => addVersion(c, owner.id, documentId));
    await makeReady(v3, documentId);
    expect(await activate(v3)).toBe(true);
    await makeReady(v2, documentId);
    expect(await activate(v2)).toBe(false);
    expect(await activeOf(documentId)).toBe(v3);
  });

  it('serialises concurrent activations to the highest version', async () => {
    const { documentId } = await seedReadyDocument(pool, owner.id);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const v = await withService(pool, (c) => addVersion(c, owner.id, documentId));
      await makeReady(v, documentId);
      ids.push(v);
    }
    await Promise.all([...ids].reverse().map((v) => activate(v)));
    expect(await activeOf(documentId)).toBe(ids[ids.length - 1]);
  });

  it('a ready version and its chunks are immutable', async () => {
    const { versionId, documentId } = await seedReadyDocument(pool, owner.id);
    await expect(
      withService(pool, (c) => c.query(`update app.document_versions set page_count = 99 where id = $1`, [versionId])),
    ).rejects.toThrow(/immutable/);
    await expect(
      withService(pool, (c) => c.query(`update app.chunks set content = 'tampered' where version_id = $1`, [versionId])),
    ).rejects.toThrow(/immutable/);
    await expect(
      withService(pool, (c) =>
        c.query(
          `insert into app.chunks (version_id, document_id, owner_id, chunk_index, page_start, page_end, kind, content, embedding)
           values ($1, $2, $3, 50, 1, 1, 'text', 'late addition', $4)`,
          [versionId, documentId, owner.id, vec(5)],
        ),
      ),
    ).rejects.toThrow(/cannot add chunks/);
  });

  it('rejects invalid status transitions', async () => {
    const { documentId } = await seedReadyDocument(pool, owner.id);
    const v = await withService(pool, (c) => addVersion(c, owner.id, documentId));
    await expect(
      withService(pool, (c) => c.query(`update app.document_versions set status = 'ready' where id = $1`, [v])),
    ).rejects.toThrow(/invalid version status transition/);
  });

  it('cannot point a document at a version of a different document', async () => {
    const a = await seedReadyDocument(pool, owner.id);
    const b = await seedReadyDocument(pool, owner.id);
    await expect(
      withService(pool, (c) =>
        c.query('update app.documents set active_version_id = $1 where id = $2', [b.versionId, a.documentId]),
      ),
    ).rejects.toThrow(/foreign key/);
  });
});

describe('soft delete', () => {
  it('atomically enqueues a deletion job with a snapshot of storage paths and blocks new versions', async () => {
    const { documentId } = await seedReadyDocument(pool, owner.id);
    await withUser(pool, owner.id, (c) => c.query('update app.documents set deleted_at = now() where id = $1', [documentId]));
    const job = await pool.query('select status, storage_paths from app.deletion_jobs where document_id = $1', [documentId]);
    expect(job.rows[0].status).toBe('pending');
    expect(job.rows[0].storage_paths).toHaveLength(1);
    expect(job.rows[0].storage_paths[0]).toMatch(new RegExp(`^${owner.id}/${documentId}/`));

    await expect(withUser(pool, owner.id, (c) => addVersion(c, owner.id, documentId))).rejects.toThrow(/being deleted/);
    // No "undelete".
    const r = await withUser(pool, owner.id, (c) =>
      c.query('update app.documents set deleted_at = null where id = $1', [documentId]),
    );
    expect(r.rowCount).toBe(0);
  });

  it('hard delete cascades versions and chunks', async () => {
    const { documentId, versionId } = await seedReadyDocument(pool, owner.id, { chunks: ['a', 'b', 'c'] });
    await withService(pool, (c) => c.query('delete from app.documents where id = $1', [documentId]));
    const v = await pool.query('select count(*)::int n from app.document_versions where id = $1', [versionId]);
    const ch = await pool.query('select count(*)::int n from app.chunks where version_id = $1', [versionId]);
    expect(v.rows[0].n).toBe(0);
    expect(ch.rows[0].n).toBe(0);
  });
});

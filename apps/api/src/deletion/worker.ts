import type { Pool } from '../db/pool.js';
import { withService } from '../db/tx.js';
import type { Storage } from '../providers/types.js';

export const MAX_DELETE_ATTEMPTS = 8;
export const REDACTED_ANSWER = '[Removed: this answer cited a document that has since been deleted.]';

export interface DeletionDeps {
  pool: Pool;
  storage: Storage;
  log?: (msg: string, meta?: unknown) => void;
}

interface Job {
  id: string;
  document_id: string;
  owner_id: string;
  storage_paths: string[];
  attempts: number;
}

export async function claimDeletionJob(pool: Pool): Promise<Job | null> {
  return withService(pool, async (c) => {
    const r = await c.query<Job>(
      `update app.deletion_jobs j
          set status = 'running', attempts = j.attempts + 1, locked_until = now() + interval '5 minutes'
        where j.id = (
                select id from app.deletion_jobs
                 where (status = 'pending' and next_attempt_at <= now())
                    or (status = 'running' and locked_until < now())
                 order by created_at
                 for update skip locked
                 limit 1)
      returning j.id, j.document_id, j.owner_id, j.storage_paths, j.attempts`,
    );
    return r.rows[0] ?? null;
  });
}

/**
 * Purge everything derived from a document. Each step is idempotent, so a job that
 * crashes or fails part-way is simply re-run from the top:
 *   1. storage objects of every version (snapshot taken at soft-delete time),
 *   2. answers that cited the document are redacted (the snippets *are* document text),
 *   3. the document row; versions and chunks cascade.
 */
export async function processDeletionJob(deps: DeletionDeps, job: Job): Promise<'done' | 'retry' | 'failed'> {
  try {
    // Include any version paths that exist now, in case a snapshot was incomplete.
    const current = await withService(deps.pool, (c) =>
      c.query<{ storage_path: string }>(
        'select storage_path from app.document_versions where document_id = $1 and owner_id = $2',
        [job.document_id, job.owner_id],
      ),
    );
    const paths = [...new Set([...job.storage_paths, ...current.rows.map((r) => r.storage_path)])];
    await deps.storage.remove(paths);

    await withService(deps.pool, async (c) => {
      await c.query(
        `update app.messages
            set content = $3, sentences = '[]'::jsonb, citations = '[]'::jsonb, redacted = true
          where owner_id = $1 and citations @> jsonb_build_array(jsonb_build_object('documentId', $2::text))`,
        [job.owner_id, job.document_id, REDACTED_ANSWER],
      );
      await c.query('delete from app.documents where id = $1 and owner_id = $2', [job.document_id, job.owner_id]);
      await c.query(
        `update app.deletion_jobs set status = 'done', completed_at = now(), locked_until = null, last_error = null
          where id = $1`,
        [job.id],
      );
    });
    deps.log?.('deletion finished', { documentId: job.document_id });
    return 'done';
  } catch (err) {
    const giveUp = job.attempts >= MAX_DELETE_ATTEMPTS;
    deps.log?.('deletion error', { documentId: job.document_id, attempt: job.attempts, error: (err as Error).message });
    await withService(deps.pool, (c) =>
      c.query(
        `update app.deletion_jobs
            set status = $2, last_error = $3, locked_until = null,
                next_attempt_at = now() + make_interval(secs => $4)
          where id = $1 and status = 'running'`,
        [job.id, giveUp ? 'failed' : 'pending', (err as Error).message.slice(0, 500), Math.min(600, 5 * 2 ** job.attempts)],
      ),
    );
    return giveUp ? 'failed' : 'retry';
  }
}

export async function runDeletionOnce(deps: DeletionDeps): Promise<boolean> {
  const job = await claimDeletionJob(deps.pool);
  if (!job) return false;
  await processDeletionJob(deps, job);
  return true;
}

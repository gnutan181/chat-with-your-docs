import type { Pool } from '../db/pool.js';
import { withService } from '../db/tx.js';
import { ProviderError, type Providers } from '../providers/types.js';
import { chunkPages, embeddingText } from './chunker.js';
import { scanForInjection } from './injection.js';

export const MAX_INGEST_ATTEMPTS = 3;
const LEASE = '10 minutes';

export interface IngestionDeps {
  pool: Pool;
  providers: Pick<Providers, 'parser' | 'embedder' | 'storage'>;
  maxPages: number;
  log?: (msg: string, meta?: unknown) => void;
}

interface ClaimedVersion {
  id: string;
  document_id: string;
  owner_id: string;
  storage_path: string;
  original_filename: string;
  attempts: number;
  title: string;
}

export class IngestionError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
  }
}

/**
 * Claim the next queued version (or one whose lease expired after a crash) with
 * FOR UPDATE SKIP LOCKED, so multiple workers/instances never process the same version.
 */
export async function claimNextVersion(pool: Pool): Promise<ClaimedVersion | null> {
  return withService(pool, async (c) => {
    const r = await c.query<ClaimedVersion>(
      `update app.document_versions v
          set status = 'processing', attempts = v.attempts + 1, locked_until = now() + interval '${LEASE}', error = null
         from app.documents d
        where v.id = (
                select id from app.document_versions
                 where (status = 'queued' and next_attempt_at <= now())
                    or (status = 'processing' and locked_until < now())
                 order by created_at
                 for update skip locked
                 limit 1)
          and d.id = v.document_id and d.owner_id = v.owner_id
      returning v.id, v.document_id, v.owner_id, v.storage_path, v.original_filename, v.attempts, d.title`,
    );
    return r.rows[0] ?? null;
  });
}

function toVectorLiteral(v: number[]): string {
  return `[${v.join(',')}]`;
}

export async function processVersion(deps: IngestionDeps, v: ClaimedVersion): Promise<'ready' | 'failed' | 'retry'> {
  const log = deps.log ?? (() => undefined);
  try {
    const pdf = await deps.providers.storage.get(v.storage_path);
    const pages = await deps.providers.parser.parse(pdf, v.original_filename);
    if (pages.length > deps.maxPages) {
      throw new IngestionError(`Document has ${pages.length} pages; the limit is ${deps.maxPages}.`, false);
    }
    const chunks = chunkPages(pages);
    if (chunks.length === 0) {
      throw new IngestionError('No extractable text was found in this PDF.', false);
    }
    const injectionFlags = scanForInjection(chunks.map((c) => c.content));
    const embeddings = await deps.providers.embedder.embedDocuments(chunks.map((c) => embeddingText(v.title, c)));
    if (embeddings.length !== chunks.length) throw new IngestionError('Embedding count mismatch', true);

    // Single transaction: write chunks, mark ready, activate. Readers either see the old
    // active version with its chunks or the new one with its chunks, never a mix.
    const outcome = await withService(deps.pool, async (c) => {
      const doc = await c.query<{ deleted_at: string | null }>(
        'select deleted_at from app.documents where id = $1 and owner_id = $2 for update',
        [v.document_id, v.owner_id],
      );
      const lease = await c.query<{ status: string; attempts: number }>(
        'select status, attempts from app.document_versions where id = $1 and owner_id = $2 for update',
        [v.id, v.owner_id],
      );
      if (lease.rows[0]?.status !== 'processing' || lease.rows[0]?.attempts !== v.attempts) {
        return 'lost_lease' as const; // another worker took over after our lease expired
      }
      if (!doc.rows[0] || doc.rows[0].deleted_at) {
        await c.query(
          `update app.document_versions set status = 'failed', error = 'Document was deleted', locked_until = null
            where id = $1 and owner_id = $2`,
          [v.id, v.owner_id],
        );
        return 'deleted' as const;
      }
      await c.query('delete from app.chunks where version_id = $1 and owner_id = $2', [v.id, v.owner_id]);
      await c.query(
        `insert into app.chunks (version_id, document_id, owner_id, chunk_index, page_start, page_end, section_path, kind, content, embedding)
         select $1, $2, $3, t.idx, t.ps, t.pe, t.sp, t.kind, t.content, t.emb::extensions.vector
           from unnest($4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[], $10::text[])
                as t(idx, ps, pe, sp, kind, content, emb)`,
        [
          v.id,
          v.document_id,
          v.owner_id,
          chunks.map((ch) => ch.chunkIndex),
          chunks.map((ch) => ch.pageStart),
          chunks.map((ch) => ch.pageEnd),
          chunks.map((ch) => ch.sectionPath),
          chunks.map((ch) => ch.kind),
          chunks.map((ch) => ch.content),
          embeddings.map(toVectorLiteral),
        ],
      );
      await c.query(
        `update app.document_versions
            set status = 'ready', page_count = $3, injection_flags = $4, ready_at = now(), locked_until = null, error = null
          where id = $1 and owner_id = $2`,
        [v.id, v.owner_id, pages.length, injectionFlags],
      );
      await c.query('select app.activate_version($1)', [v.id]);
      return 'ready' as const;
    });
    log('ingestion finished', { versionId: v.id, outcome, chunks: chunks.length });
    return outcome === 'ready' ? 'ready' : 'failed';
  } catch (err) {
    const retryable =
      err instanceof IngestionError || err instanceof ProviderError ? err.retryable : true;
    const message =
      err instanceof IngestionError ? err.message : 'Processing failed. It will be retried automatically.';
    const giveUp = !retryable || v.attempts >= MAX_INGEST_ATTEMPTS;
    log('ingestion error', { versionId: v.id, attempt: v.attempts, giveUp, error: (err as Error).message });
    await withService(deps.pool, (c) =>
      c.query(
        `update app.document_versions
            set status = $3, error = $4, locked_until = null,
                next_attempt_at = now() + make_interval(secs => $5)
          where id = $1 and owner_id = $2 and status = 'processing' and attempts = $6`,
        [
          v.id,
          v.owner_id,
          giveUp ? 'failed' : 'queued',
          giveUp ? (err instanceof IngestionError ? err.message : 'Processing failed after several attempts.') : message,
          giveUp ? 0 : 15 * 2 ** (v.attempts - 1),
          v.attempts,
        ],
      ),
    );
    return giveUp ? 'failed' : 'retry';
  }
}

/** Process at most one version. Returns false when the queue is empty. */
export async function runIngestionOnce(deps: IngestionDeps): Promise<boolean> {
  const v = await claimNextVersion(deps.pool);
  if (!v) return false;
  await processVersion(deps, v);
  return true;
}

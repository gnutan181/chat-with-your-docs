import { createHash, randomUUID } from 'node:crypto';
import type { DocumentDto } from '@virallens/shared';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Pool, DbClient } from '../db/pool.js';
import { withUser } from '../db/tx.js';
import { HttpError, notFound } from '../errors.js';
import { currentUser } from '../middleware/auth.js';
import type { Storage } from '../providers/types.js';

const IdParam = z.string().uuid({ message: 'Invalid id' });
const TitleBody = z.object({ title: z.string().trim().min(1).max(300) });
const UploadFields = z.object({ title: z.string().trim().min(1).max(300).optional() });

export const SIGNED_URL_TTL_SECONDS = 120;

interface DocRow {
  id: string;
  title: string;
  active_version_id: string | null;
  deleted_at: Date | null;
  created_at: Date;
  versions: {
    id: string;
    version_no: number;
    status: 'queued' | 'processing' | 'ready' | 'failed';
    page_count: number | null;
    injection_flags: string[];
    error: string | null;
    created_at: string;
  }[];
}

export async function loadDocuments(c: DbClient, documentId?: string): Promise<DocumentDto[]> {
  const r = await c.query<DocRow>(
    `select d.id, d.title, d.active_version_id, d.deleted_at, d.created_at,
            coalesce(json_agg(json_build_object(
              'id', v.id, 'version_no', v.version_no, 'status', v.status, 'page_count', v.page_count,
              'injection_flags', v.injection_flags, 'error', v.error, 'created_at', v.created_at
            ) order by v.version_no desc) filter (where v.id is not null), '[]') as versions
       from app.documents d
       left join app.document_versions v on v.document_id = d.id
      where ($1::uuid is null or d.id = $1)
      group by d.id
      order by d.created_at desc`,
    [documentId ?? null],
  );
  return r.rows.map((d) => ({
    id: d.id,
    title: d.title,
    activeVersionId: d.active_version_id,
    createdAt: new Date(d.created_at).toISOString(),
    deleting: d.deleted_at !== null,
    versions: d.versions.map((v) => ({
      id: v.id,
      documentId: d.id,
      versionNo: v.version_no,
      status: v.status,
      pageCount: v.page_count,
      injectionFlags: v.injection_flags,
      error: v.error,
      createdAt: new Date(v.created_at).toISOString(),
      isActive: v.id === d.active_version_id,
    })),
  }));
}

function sanitizeFilename(name: string): string {
  // multer decodes multipart filenames as latin1; recover UTF-8 and strip paths/control chars.
  const utf8 = Buffer.from(name, 'latin1').toString('utf8');
  const base = utf8.split(/[\\/]/).pop() ?? 'document.pdf';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return clean || 'document.pdf';
}

function titleFromFilename(filename: string): string {
  return filename.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim().slice(0, 300) || 'Untitled document';
}

export function isPdf(buf: Buffer): boolean {
  // The PDF header must appear within the first 1024 bytes (per the spec's leniency).
  return buf.subarray(0, 1024).includes(Buffer.from('%PDF-'));
}

export function documentsRouter(deps: { pool: Pool; storage: Storage; maxUploadBytes: number; uploadLimiter?: RequestHandler }) {
  const r = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: deps.maxUploadBytes, files: 1, fields: 5 },
  });
  const singlePdf = (req: Request, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(new HttpError(413, 'file_too_large', `PDF exceeds the ${Math.round(deps.maxUploadBytes / 1048576)} MB limit`));
        }
        return next(new HttpError(400, 'invalid_upload', err.message));
      }
      next(err);
    });
  };
  const limiter = deps.uploadLimiter ?? ((_req: Request, _res: Response, next: NextFunction) => next());

  async function storeVersion(req: Request, documentId: string | null): Promise<DocumentDto> {
    const user = currentUser(req);
    const file = req.file;
    if (!file) throw new HttpError(400, 'missing_file', 'Attach a PDF in the "file" field');
    if (!isPdf(file.buffer)) throw new HttpError(415, 'not_a_pdf', 'Only PDF files are supported');
    const fields = UploadFields.parse(req.body ?? {});
    const filename = sanitizeFilename(file.originalname);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const versionId = randomUUID();

    return withUser(deps.pool, user.id, async (c) => {
      let docId = documentId;
      if (!docId) {
        const created = await c.query<{ id: string }>(
          'insert into app.documents (owner_id, title) values ($1, $2) returning id',
          [user.id, fields.title ?? titleFromFilename(filename)],
        );
        docId = created.rows[0]!.id;
      } else {
        const existing = await c.query<{ deleted_at: Date | null }>(
          'select deleted_at from app.documents where id = $1',
          [docId],
        );
        if (existing.rowCount === 0) throw notFound('Document');
        if (existing.rows[0]!.deleted_at) throw new HttpError(409, 'document_deleting', 'Document is being deleted');
        const latest = await c.query<{ sha256: string }>(
          `select sha256 from app.document_versions where document_id = $1 and status <> 'failed'
            order by version_no desc limit 1`,
          [docId],
        );
        if (latest.rows[0]?.sha256 === sha256) {
          throw new HttpError(409, 'duplicate_version', 'This file is identical to the latest version');
        }
      }
      const storagePath = `${user.id}/${docId}/${versionId}.pdf`;
      await c.query(
        `insert into app.document_versions (id, document_id, owner_id, version_no, storage_path, original_filename, byte_size, sha256)
         values ($1, $2, $3, 0, $4, $5, $6, $7)`,
        [versionId, docId, user.id, storagePath, filename, file.size, sha256],
      );
      // Upload inside the transaction: if storage fails, no version row is committed.
      await deps.storage.put(storagePath, file.buffer, 'application/pdf');
      return (await loadDocuments(c, docId))[0]!;
    });
  }

  r.get('/documents', async (req, res) => {
    const user = currentUser(req);
    const docs = await withUser(deps.pool, user.id, (c) => loadDocuments(c));
    res.json({ documents: docs });
  });

  r.post('/documents', limiter, singlePdf, async (req, res) => {
    res.status(201).json({ document: await storeVersion(req, null) });
  });

  r.get('/documents/:id', async (req, res) => {
    const user = currentUser(req);
    const id = IdParam.parse(req.params.id);
    const docs = await withUser(deps.pool, user.id, (c) => loadDocuments(c, id));
    if (!docs[0]) throw notFound('Document');
    res.json({ document: docs[0] });
  });

  r.post('/documents/:id/versions', limiter, singlePdf, async (req, res) => {
    const id = IdParam.parse(req.params.id);
    res.status(201).json({ document: await storeVersion(req, id) });
  });

  r.patch('/documents/:id', async (req, res) => {
    const user = currentUser(req);
    const id = IdParam.parse(req.params.id);
    const { title } = TitleBody.parse(req.body);
    const doc = await withUser(deps.pool, user.id, async (c) => {
      const u = await c.query('update app.documents set title = $2 where id = $1', [id, title]);
      if (u.rowCount === 0) throw notFound('Document');
      return (await loadDocuments(c, id))[0]!;
    });
    res.json({ document: doc });
  });

  r.delete('/documents/:id', async (req, res) => {
    const user = currentUser(req);
    const id = IdParam.parse(req.params.id);
    await withUser(deps.pool, user.id, async (c) => {
      // Soft delete: instantly invisible to retrieval; the trigger enqueues the purge job.
      const u = await c.query('update app.documents set deleted_at = now() where id = $1 and deleted_at is null', [id]);
      if (u.rowCount === 0) {
        const exists = await c.query('select 1 from app.documents where id = $1', [id]);
        if (exists.rowCount === 0) throw notFound('Document');
      }
    });
    res.status(202).json({ status: 'deleting' });
  });

  r.get('/documents/:id/deletion', async (req, res) => {
    const user = currentUser(req);
    const id = IdParam.parse(req.params.id);
    const job = await withUser(deps.pool, user.id, (c) =>
      c.query<{ status: string; attempts: number; last_error: string | null }>(
        'select status, attempts, last_error from app.deletion_jobs where document_id = $1',
        [id],
      ),
    );
    if (!job.rows[0]) throw notFound('Deletion');
    res.json({ status: job.rows[0].status, attempts: job.rows[0].attempts });
  });

  r.get('/documents/:id/versions/:versionId/file', async (req, res) => {
    const user = currentUser(req);
    const id = IdParam.parse(req.params.id);
    const versionId = IdParam.parse(req.params.versionId);
    const row = await withUser(deps.pool, user.id, (c) =>
      c.query<{ storage_path: string }>(
        `select v.storage_path from app.document_versions v
           join app.documents d on d.id = v.document_id
          where v.id = $1 and v.document_id = $2 and d.deleted_at is null`,
        [versionId, id],
      ),
    );
    if (!row.rows[0]) throw notFound('Document version');
    const url = await deps.storage.signedUrl(row.rows[0].storage_path, SIGNED_URL_TTL_SECONDS);
    res.set('Cache-Control', 'no-store').json({ url, expiresIn: SIGNED_URL_TTL_SECONDS });
  });

  return r;
}

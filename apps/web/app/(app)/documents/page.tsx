'use client';
import type { DocumentDto } from '@virallens/shared';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { api, ApiError } from '@/lib/api';
import { activeVersion, formatDate, INJECTION_FLAG_LABELS, isBusy, latestVersion } from '@/lib/format';

const MAX_MB = 25;

function validateFile(file: File): string | null {
  const looksPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!looksPdf) return `${file.name}: only PDF files are supported.`;
  if (file.size > MAX_MB * 1024 * 1024) return `${file.name}: larger than ${MAX_MB} MB.`;
  return null;
}

export default function DocumentsPage() {
  const [docs, setDocs] = useState<DocumentDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      setDocs(await api.listDocuments());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load documents.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll while anything is being processed or deleted.
  const busy = docs?.some(isBusy) ?? false;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(refresh, 2500);
    return () => clearInterval(t);
  }, [busy, refresh]);

  async function uploadFiles(files: File[], documentId?: string) {
    setError(null);
    for (const file of files) {
      const invalid = validateFile(file);
      if (invalid) {
        setError(invalid);
        continue;
      }
      setUploading((u) => [...u, file.name]);
      try {
        await api.upload(file, documentId);
      } catch (err) {
        setError(err instanceof ApiError ? `${file.name}: ${err.message}` : `${file.name}: upload failed.`);
      } finally {
        setUploading((u) => u.filter((n) => n !== file.name));
      }
    }
    await refresh();
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    void uploadFiles(Array.from(e.dataTransfer.files));
  }

  return (
    <main className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-6 sm:py-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">Your documents</h1>
            <p className="text-sm text-slate-500">Private to your account. Answers only use each document’s active version.</p>
          </div>
          <Link href="/chat" className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700">
            Ask a question
          </Link>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`mt-6 rounded-xl border-2 border-dashed p-6 text-center transition ${dragging ? 'border-indigo-400 bg-indigo-50' : 'border-slate-300 bg-white'}`}
        >
          <p className="text-sm text-slate-600">Drag PDFs here, or</p>
          <button
            onClick={() => fileInput.current?.click()}
            className="mt-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-slate-50"
          >
            Choose PDF files
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            hidden
            data-testid="upload-input"
            onChange={(e) => {
              void uploadFiles(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
          <p className="mt-2 text-xs text-slate-400">PDF only, up to {MAX_MB} MB each. Tables and multi-page layouts are supported.</p>
          {uploading.length > 0 && (
            <p role="status" className="mt-3 text-sm text-indigo-700">
              Uploading {uploading.join(', ')}…
            </p>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <section className="mt-6 space-y-3" aria-label="Documents">
          {docs === null && !error && <p className="text-sm text-slate-500">Loading…</p>}
          {docs?.length === 0 && (
            <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
              No documents yet. Upload a PDF to get started.
            </p>
          )}
          {docs?.map((doc) => (
            <DocumentCard key={doc.id} doc={doc} onUploadVersion={(f) => uploadFiles([f], doc.id)} onChanged={refresh} />
          ))}
        </section>
      </div>
    </main>
  );
}

function DocumentCard({
  doc,
  onUploadVersion,
  onChanged,
}: {
  doc: DocumentDto;
  onUploadVersion: (file: File) => void;
  onChanged: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const latest = latestVersion(doc);
  const active = activeVersion(doc);
  const pendingNewer = latest && active && latest.versionNo > active.versionNo && latest.status !== 'failed';
  const flags = active?.injectionFlags ?? latest?.injectionFlags ?? [];

  async function remove() {
    setError(null);
    try {
      await api.deleteDocument(doc.id);
      setConfirming(false);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed.');
    }
  }

  return (
    <article className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" data-testid="document-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-medium" title={doc.title}>
            {doc.title}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            {doc.deleting ? <StatusBadge status="deleting" /> : latest && <StatusBadge status={active ? 'ready' : latest.status} />}
            {active && (
              <span>
                Active: v{active.versionNo}
                {active.pageCount ? ` · ${active.pageCount} pages` : ''}
              </span>
            )}
            {pendingNewer && <span className="text-blue-700">v{latest.versionNo} processing; answers use v{active.versionNo} until it is ready</span>}
            {latest?.status === 'failed' && <span className="text-red-700">v{latest.versionNo}: {latest.error ?? 'processing failed'}</span>}
            {latest && latest.status === 'queued' && latest.error && <span className="text-amber-700">{latest.error}</span>}
          </div>
        </div>
        {!doc.deleting && (
          <div className="flex flex-wrap gap-2">
            {active && (
              <Link
                href={`/chat?doc=${doc.id}`}
                className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-50"
              >
                Ask
              </Link>
            )}
            <button
              onClick={() => versionInput.current?.click()}
              className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-50"
            >
              New version
            </button>
            <input
              ref={versionInput}
              type="file"
              accept="application/pdf,.pdf"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUploadVersion(f);
                e.target.value = '';
              }}
            />
            <button
              onClick={() => setConfirming(true)}
              className="rounded-md border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
            >
              Delete
            </button>
          </div>
        )}
      </div>

      {flags.length > 0 && !doc.deleting && (
        <div role="note" className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <strong>Heads up:</strong> this document contains text that{' '}
          {flags.map((f) => INJECTION_FLAG_LABELS[f] ?? f).join('; ')}. It is treated strictly as data and can’t change
          how answers are produced, but review answers citing it with care.
        </div>
      )}

      {confirming && (
        <div role="alertdialog" aria-label="Confirm delete" className="mt-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm">
          <p className="text-red-900">
            Delete “{doc.title}” and all {doc.versions.length} version(s)? The file, its extracted text and any answers
            quoting it will be permanently removed.
          </p>
          <div className="mt-2 flex gap-2">
            <button onClick={remove} className="rounded-md bg-red-600 px-3 py-1 text-xs font-medium text-white hover:bg-red-700">
              Delete permanently
            </button>
            <button onClick={() => setConfirming(false)} className="rounded-md px-3 py-1 text-xs hover:bg-red-100">
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}

      {doc.versions.length > 0 && !doc.deleting && (
        <div className="mt-3">
          <button onClick={() => setExpanded((e) => !e)} className="text-xs text-slate-500 hover:text-slate-800" aria-expanded={expanded}>
            {expanded ? 'Hide' : 'Show'} version history ({doc.versions.length})
          </button>
          {expanded && (
            <ol className="mt-2 divide-y divide-slate-100 rounded-md border border-slate-100 text-xs">
              {doc.versions.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="font-medium">
                    v{v.versionNo}
                    {v.isActive && <span className="ml-2 rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700">active</span>}
                  </span>
                  <span className="text-slate-500">{formatDate(v.createdAt)}</span>
                  <StatusBadge status={v.status} />
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </article>
  );
}

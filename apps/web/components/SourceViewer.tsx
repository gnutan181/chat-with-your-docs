'use client';
import type { Citation } from '@virallens/shared';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';

const PdfPane = dynamic(() => import('./PdfPane'), {
  ssr: false,
  loading: () => <p className="p-6 text-sm text-slate-500">Loading viewer…</p>,
});

export function SourceViewer({ citation, index, onClose }: { citation: Citation; index: number; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(citation.pageStart);
  const [numPages, setNumPages] = useState<number | null>(null);
  const [versionNote, setVersionNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    setError(null);
    setPage(citation.pageStart);
    setVersionNote(null);
    api
      .fileUrl(citation.documentId, citation.versionId)
      .then((r) => !cancelled && setUrl(r.url))
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError && err.status === 404 ? 'This document has been deleted.' : 'Could not open the source file.');
      });
    api
      .getDocument(citation.documentId)
      .then((doc) => {
        if (cancelled) return;
        const active = doc.versions.find((v) => v.isActive);
        if (active && active.id !== citation.versionId) {
          setVersionNote(
            `This answer cites version ${citation.versionNo}. The document's active version is now v${active.versionNo}; ask again to get an answer from it.`,
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [citation]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pages = citation.pageStart === citation.pageEnd ? `page ${citation.pageStart}` : `pages ${citation.pageStart}–${citation.pageEnd}`;

  return (
    <aside
      aria-label="Source viewer"
      data-testid="source-viewer"
      className="fixed inset-0 z-30 flex flex-col bg-white lg:static lg:z-auto lg:w-[46%] lg:max-w-2xl lg:border-l lg:border-slate-200"
    >
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-indigo-700">Source [{index}]</p>
          <h2 className="truncate font-medium" title={citation.documentTitle}>
            {citation.documentTitle}
          </h2>
          <p className="text-xs text-slate-500">
            Version {citation.versionNo} · {pages}
            {citation.sectionPath ? ` · ${citation.sectionPath}` : ''}
          </p>
        </div>
        <button onClick={onClose} className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100" aria-label="Close source viewer">
          ✕
        </button>
      </div>

      {versionNote && <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">{versionNote}</p>}

      <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Cited passage</p>
        <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-sm text-slate-800" data-testid="cited-snippet">
          {citation.snippet}
        </p>
      </div>

      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-2 text-sm">
        <button
          onClick={() => setPage((p) => Math.max(1, p - 1))}
          disabled={page <= 1}
          className="rounded-md border border-slate-300 px-2 py-0.5 disabled:opacity-40"
        >
          ‹ Prev
        </button>
        <span className="text-slate-600" data-testid="viewer-page">
          Page {page}
          {numPages ? ` of ${numPages}` : ''}
          {page >= citation.pageStart && page <= citation.pageEnd ? ' (cited)' : ''}
        </span>
        <button
          onClick={() => setPage((p) => (numPages ? Math.min(numPages, p + 1) : p + 1))}
          disabled={numPages !== null && page >= numPages}
          className="rounded-md border border-slate-300 px-2 py-0.5 disabled:opacity-40"
        >
          Next ›
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto bg-slate-100 p-3">
        {error && <p className="p-4 text-sm text-red-700">{error}</p>}
        {url && !error && (
          <div className="mx-auto max-w-full bg-white shadow">
            <PdfPane url={url} page={page} highlight={citation.snippet} onNumPages={setNumPages} onError={() => setError('Could not load the PDF.')} />
          </div>
        )}
      </div>
    </aside>
  );
}

'use client';
// Client-only (loaded via next/dynamic with ssr:false): pdf.js needs browser APIs.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';

pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

const norm = (s: string) => s.toLowerCase().replace(/[|*#_`]/g, ' ').replace(/\s+/g, ' ').trim();
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export default function PdfPane({
  url,
  page,
  highlight,
  onNumPages,
  onError,
}: {
  url: string;
  page: number;
  highlight: string;
  onNumPages: (n: number) => void;
  onError: (message: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.floor(entry!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const target = useMemo(() => norm(highlight), [highlight]);
  const file = useMemo(() => ({ url }), [url]);

  return (
    <div ref={container} className="w-full">
      <Document
        file={file}
        onLoadSuccess={(pdf) => onNumPages(pdf.numPages)}
        onLoadError={(e) => onError(e.message)}
        loading={<p className="p-6 text-sm text-slate-500">Loading PDF…</p>}
        error={<p className="p-6 text-sm text-red-700">Could not load the PDF.</p>}
      >
        <Page
          pageNumber={page}
          width={width}
          renderAnnotationLayer={false}
          customTextRenderer={({ str }) => {
            const n = norm(str);
            return n.length >= 4 && target.includes(n)
              ? `<mark class="pdf-highlight">${escapeHtml(str)}</mark>`
              : escapeHtml(str);
          }}
          loading={<p className="p-6 text-sm text-slate-500">Rendering page…</p>}
        />
      </Document>
    </div>
  );
}

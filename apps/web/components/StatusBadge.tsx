import type { DocumentVersionDto } from '@virallens/shared';

const STYLES: Record<DocumentVersionDto['status'] | 'deleting', string> = {
  queued: 'bg-slate-100 text-slate-700',
  processing: 'bg-blue-50 text-blue-700',
  ready: 'bg-emerald-50 text-emerald-700',
  failed: 'bg-red-50 text-red-700',
  deleting: 'bg-slate-200 text-slate-600',
};

const LABELS: Record<DocumentVersionDto['status'] | 'deleting', string> = {
  queued: 'Queued',
  processing: 'Processing…',
  ready: 'Ready',
  failed: 'Failed',
  deleting: 'Deleting…',
};

export function StatusBadge({ status }: { status: DocumentVersionDto['status'] | 'deleting' }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[status]}`}>
      {LABELS[status]}
    </span>
  );
}

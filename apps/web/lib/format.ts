import type { DocumentDto, DocumentVersionDto } from '@virallens/shared';

export function latestVersion(doc: DocumentDto): DocumentVersionDto | undefined {
  return doc.versions[0];
}

export function activeVersion(doc: DocumentDto): DocumentVersionDto | undefined {
  return doc.versions.find((v) => v.isActive);
}

export function isBusy(doc: DocumentDto): boolean {
  return doc.deleting || doc.versions.some((v) => v.status === 'queued' || v.status === 'processing');
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export const INJECTION_FLAG_LABELS: Record<string, string> = {
  ignore_instructions: 'asks an AI to ignore its instructions',
  role_override: 'tries to change an AI’s role',
  prompt_markup: 'contains prompt-style markup',
  exfiltration: 'contains links that could leak data',
  answer_manipulation: 'tries to dictate answers',
  system_prompt_probe: 'asks for hidden instructions',
};

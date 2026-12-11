import { z } from 'zod';
import { fetchJson, ProviderError, type ParsedPage, type Parser } from './types.js';

const UploadResponse = z.object({ id: z.string() });
const JobResponse = z.object({ status: z.string() });
const ResultResponse = z.object({
  pages: z.array(
    z.object({
      page: z.number().int(),
      md: z.string().optional().nullable(),
      text: z.string().optional().nullable(),
    }),
  ),
});

export interface LlamaParseOptions {
  apiKey: string;
  baseUrl?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * LlamaParse (LlamaCloud) client: upload -> poll job -> fetch per-page markdown.
 * Markdown output preserves headings and renders tables as pipe tables, which the
 * chunker keeps intact.
 */
export function llamaParse(opts: LlamaParseOptions): Parser {
  const base = (opts.baseUrl ?? 'https://api.cloud.llamaindex.ai').replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${opts.apiKey}`, Accept: 'application/json' };
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pollInterval = opts.pollIntervalMs ?? 2000;
  const timeout = opts.timeoutMs ?? 10 * 60_000;

  return {
    name: 'llamaparse',
    async parse(pdf, filename) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), filename);
      const upload = UploadResponse.parse(
        await fetchJson(`${base}/api/v1/parsing/upload`, { method: 'POST', headers, body: form }, 'LlamaParse'),
      );

      const started = Date.now();
      for (;;) {
        const job = JobResponse.parse(
          await fetchJson(`${base}/api/v1/parsing/job/${upload.id}`, { headers }, 'LlamaParse'),
        );
        const status = job.status.toUpperCase();
        if (status === 'SUCCESS') break;
        if (status === 'ERROR' || status === 'CANCELED' || status === 'CANCELLED') {
          throw new ProviderError(`LlamaParse job ${upload.id} ended with status ${status}`, false);
        }
        if (Date.now() - started > timeout) {
          throw new ProviderError(`LlamaParse job ${upload.id} timed out`, true);
        }
        await sleep(pollInterval);
      }

      const result = ResultResponse.parse(
        await fetchJson(`${base}/api/v1/parsing/job/${upload.id}/result/json`, { headers }, 'LlamaParse'),
      );
      return result.pages
        .map((p): ParsedPage => ({ pageNumber: p.page, markdown: (p.md ?? p.text ?? '').trim() }))
        .sort((a, b) => a.pageNumber - b.pageNumber);
    },
  };
}

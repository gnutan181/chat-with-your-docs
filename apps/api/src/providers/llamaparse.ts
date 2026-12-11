import { z } from "zod";
import {
  fetchJson,
  ProviderError,
  type ParsedPage,
  type Parser,
} from "./types.js";

const UploadResponse = z.object({ id: z.string() });
const JobResponse = z.object({
  job: z.object({
    status: z.string(),
    error_message: z.string().nullable().optional(),
  }),
});
const ResultResponse = z.object({
  job: z.object({
    status: z.string(),
    error_message: z.string().nullable().optional(),
  }),
  markdown: z.object({
    pages: z.array(
      z.object({
        page_number: z.number().int(),
        markdown: z.string().optional().nullable(),
        success: z.boolean().optional(),
        error: z.string().optional(),
      }),
    ),
  }),
});

export interface LlamaParseOptions {
  apiKey: string;
  baseUrl?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * LlamaParse v2 (LlamaCloud) client: upload -> poll job -> fetch per-page markdown.
 * Markdown output preserves headings and renders tables as pipe tables, which the
 * chunker keeps intact.
 */
export function llamaParse(opts: LlamaParseOptions): Parser {
  const base = (opts.baseUrl ?? "https://api.cloud.llamaindex.ai").replace(
    /\/$/,
    "",
  );
  const headers = {
    Authorization: `Bearer ${opts.apiKey}`,
    Accept: "application/json",
  };
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pollInterval = opts.pollIntervalMs ?? 2000;
  const timeout = opts.timeoutMs ?? 10 * 60_000;

  return {
    name: "llamaparse",
    async parse(pdf, filename) {
      const form = new FormData();
      form.append(
        "file",
        new Blob([new Uint8Array(pdf)], { type: "application/pdf" }),
        filename,
      );
      form.append(
        "configuration",
        JSON.stringify({ tier: "agentic", version: "latest" }),
      );
      const upload = UploadResponse.parse(
        await fetchJson(
          `${base}/api/v2/parse/upload`,
          { method: "POST", headers, body: form },
          "LlamaParse",
        ),
      );

      const started = Date.now();
      for (;;) {
        const job = JobResponse.parse(
          await fetchJson(
            `${base}/api/v2/parse/${encodeURIComponent(upload.id)}`,
            { headers },
            "LlamaParse",
          ),
        );
        const status = job.job.status.toUpperCase();
        if (status === "COMPLETED") break;
        if (
          status === "FAILED" ||
          status === "CANCELED" ||
          status === "CANCELLED"
        ) {
          throw new ProviderError(
            `LlamaParse job ${upload.id} ended with status ${status}${job.job.error_message ? `: ${job.job.error_message}` : ""}`,
            false,
          );
        }
        if (Date.now() - started > timeout) {
          throw new ProviderError(
            `LlamaParse job ${upload.id} timed out`,
            true,
          );
        }
        await sleep(pollInterval);
      }

      const result = ResultResponse.parse(
        await fetchJson(
          `${base}/api/v2/parse/${encodeURIComponent(upload.id)}?expand=markdown`,
          { headers },
          "LlamaParse",
        ),
      );
      const failedPage = result.markdown.pages.find(
        (page) => page.success === false,
      );
      if (failedPage) {
        throw new ProviderError(
          `LlamaParse job ${upload.id} failed on page ${failedPage.page_number}${failedPage.error ? `: ${failedPage.error}` : ""}`,
          false,
        );
      }
      return result.markdown.pages
        .map(
          (p): ParsedPage => ({
            pageNumber: p.page_number,
            markdown: (p.markdown ?? "").trim(),
          }),
        )
        .sort((a, b) => a.pageNumber - b.pageNumber);
    },
  };
}

/** A parsed page: markdown keeps headings and tables (pipe tables) intact. */
export interface ParsedPage {
  pageNumber: number;
  markdown: string;
}

export interface Parser {
  readonly name: string;
  parse(pdf: Buffer, filename: string): Promise<ParsedPage[]>;
}

export interface Embedder {
  readonly name: string;
  readonly dimensions: number;
  /**
   * Cosine similarity below which a top hit is treated as "not relevant" (pre-LLM
   * abstention). Depends on the embedding model's similarity distribution.
   */
  readonly relevanceFloor: number;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export interface GenerationSource {
  id: string; // "S1", "S2", ...
  documentTitle: string;
  pageStart: number;
  pageEnd: number;
  sectionPath: string | null;
  content: string;
}

/** Raw (unvalidated) structured output from the model. Validated in rag/validate.ts. */
export interface Generator {
  readonly name: string;
  generate(input: { system: string; prompt: string; sources: GenerationSource[]; question: string }): Promise<unknown>;
}

export interface Storage {
  put(path: string, bytes: Buffer, contentType: string): Promise<void>;
  get(path: string): Promise<Buffer>;
  /** Idempotent: removing a missing object is not an error. */
  remove(paths: string[]): Promise<void>;
  signedUrl(path: string, expiresInSeconds: number): Promise<string>;
}

export interface Providers {
  mode: 'real' | 'fake';
  parser: Parser;
  embedder: Embedder;
  generator: Generator;
  storage: Storage;
}

/** Errors from external services; `retryable` drives worker backoff. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
  }
}

export async function fetchJson(
  url: string,
  init: RequestInit & { timeoutMs?: number },
  service: string,
): Promise<unknown> {
  const { timeoutMs = 60_000, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new ProviderError(`${service} request failed: ${(err as Error).message}`, true);
  }
  const text = await res.text();
  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    throw new ProviderError(`${service} responded ${res.status}: ${text.slice(0, 300)}`, retryable);
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new ProviderError(`${service} returned non-JSON response`, true);
  }
}

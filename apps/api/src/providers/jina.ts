import { z } from 'zod';
import { fetchJson, ProviderError, type Embedder } from './types.js';

const EmbeddingsResponse = z.object({
  data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()) })),
});

/** Jina v3 embeddings using asymmetric retrieval tasks for document and query vectors. */
export function jinaEmbedder(opts: {
  apiKey: string;
  model: string;
  dimensions: number;
  relevanceFloor?: number;
  baseUrl?: string;
}): Embedder {
  const base = (opts.baseUrl ?? 'https://api.jina.ai/v1').replace(/\/$/, '');

  async function embed(texts: string[], task: 'retrieval.passage' | 'retrieval.query') {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 100) {
      const batch = texts.slice(i, i + 100);
      const json = await fetchJson(
        `${base}/embeddings`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${opts.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            model: opts.model,
            task,
            dimensions: opts.dimensions,
            input: batch,
          }),
        },
        'Jina embeddings',
      );
      const parsed = EmbeddingsResponse.safeParse(json);
      if (!parsed.success || parsed.data.data.length !== batch.length) {
        throw new ProviderError('Jina embeddings returned an unexpected payload', true);
      }
      const ordered = [...parsed.data.data].sort((a, b) => a.index - b.index);
      for (const item of ordered) {
        if (item.embedding.length !== opts.dimensions) {
          throw new ProviderError(`Expected ${opts.dimensions}-d embeddings, got ${item.embedding.length}`, false);
        }
        out.push(item.embedding);
      }
    }
    return out;
  }

  return {
    name: `jina:${opts.model}`,
    dimensions: opts.dimensions,
    relevanceFloor: opts.relevanceFloor ?? 0.55,
    embedDocuments: (texts) => embed(texts, 'retrieval.passage'),
    embedQuery: async (text) => (await embed([text], 'retrieval.query'))[0]!,
  };
}

/**
 * LOCAL / OFFLINE stand-ins, selected with PROVIDERS=fake (refused in production).
 * They exist so the full product can be run and tested end-to-end without API keys:
 *   - localParser: plain-text PDF extraction (no table structure, unlike LlamaParse)
 *   - hashingEmbedder: lexical feature-hashing vectors (no semantics, unlike Gemini)
 *   - extractiveGenerator: quotes the best-matching source sentence (no LLM)
 * The UI labels this mode clearly. Never presented as real AI output.
 */
import { extractText, getDocumentProxy } from 'unpdf';
import type { Embedder, GenerationSource, Generator, Parser } from './types.js';

const STOPWORDS = new Set(
  (
    'a an and are as at be by for from has have how i in is it its of on or that the this to was were what when ' +
    'where which who why will with does do did can could should would about into than then there their they them ' +
    'we you your our my me not no yes if any all also per'
  ).split(' '),
);

function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s')) return w.slice(0, -1);
  return w;
}

export function terms(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+(?:[.,][0-9]+)*/g) ?? [])
    .filter((w) => !STOPWORDS.has(w))
    .map(stem);
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function hashingEmbedder(dimensions = 768): Embedder {
  const embed = (text: string) => {
    const v = new Array<number>(dimensions).fill(0);
    for (const t of terms(text)) {
      const h = fnv1a(t);
      v[h % dimensions]! += (h & 0x80000000) === 0 ? 1 : -1;
    }
    const norm = Math.hypot(...v);
    return norm === 0 ? v.map((_, i) => (i === 0 ? 1 : 0)) : v.map((x) => x / norm);
  };
  return {
    name: 'local:hashing',
    dimensions,
    relevanceFloor: 0.12,
    embedDocuments: async (texts) => texts.map(embed),
    embedQuery: async (text) => embed(text),
  };
}

function sentencesOf(source: GenerationSource): string[] {
  return source.content
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3 && !/^\|?[\s:-]+\|[\s|:-]*$/.test(s));
}

export function extractiveGenerator(): Generator {
  return {
    name: 'local:extractive',
    async generate({ sources, question }) {
      const q = new Set(terms(question));
      if (q.size === 0) return { abstain: true, sentences: [] };
      const scored = sources.flatMap((s) =>
        sentencesOf(s).map((text) => {
          const t = new Set(terms(text));
          let hits = 0;
          for (const term of q) if (t.has(term)) hits++;
          return { text, sourceId: s.id, score: hits / q.size };
        }),
      );
      scored.sort((a, b) => b.score - a.score);
      const top = scored[0]?.score ?? 0;
      // A real sentence (>= 4 words), at least half the question's terms, and close to the best match.
      const best = scored
        .filter((s) => s.score >= 0.5 && s.score >= top * 0.75 && s.text.split(/\s+/).length >= 4)
        .slice(0, 2);
      if (best.length === 0) return { abstain: true, sentences: [] };
      return { abstain: false, sentences: best.map((b) => ({ text: b.text, source_ids: [b.sourceId] })) };
    },
  };
}

export function localParser(): Parser {
  return {
    name: 'local:unpdf',
    async parse(pdf) {
      const doc = await getDocumentProxy(new Uint8Array(pdf));
      const { text } = await extractText(doc, { mergePages: false });
      return text.map((t, i) => ({ pageNumber: i + 1, markdown: t.trim() }));
    },
  };
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { geminiEmbedder, geminiGenerator } from '../src/providers/gemini.js';
import { llamaParse } from '../src/providers/llamaparse.js';
import { supabaseStorage } from '../src/providers/storage.js';
import { ProviderError } from '../src/providers/types.js';

type Call = { url: string; init: RequestInit };

function mockFetch(responses: ((call: Call) => Response)[]) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    const next = responses.shift();
    if (!next) throw new Error(`unexpected fetch ${call.url}`);
    return next(call);
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe('llamaParse client', () => {
  it('uploads, polls until SUCCESS and returns per-page markdown in page order', async () => {
    const calls = mockFetch([
      json({ id: 'job-1', status: 'PENDING' }),
      json({ id: 'job-1', status: 'PENDING' }),
      json({ id: 'job-1', status: 'SUCCESS' }),
      json({ pages: [{ page: 2, md: '| a | b |\n|---|---|\n| 1 | 2 |' }, { page: 1, md: '# Title', text: 'Title' }] }),
    ]);
    const parser = llamaParse({ apiKey: 'llx-test', sleep: async () => undefined });
    const pages = await parser.parse(Buffer.from('%PDF-1.7'), 'a.pdf');
    expect(pages).toEqual([
      { pageNumber: 1, markdown: '# Title' },
      { pageNumber: 2, markdown: '| a | b |\n|---|---|\n| 1 | 2 |' },
    ]);
    expect(calls[0]!.url).toBe('https://api.cloud.llamaindex.ai/api/v1/parsing/upload');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer llx-test');
    expect(calls[0]!.init.body).toBeInstanceOf(FormData);
    expect(calls[3]!.url).toBe('https://api.cloud.llamaindex.ai/api/v1/parsing/job/job-1/result/json');
  });

  it('fails non-retryably when the job errors', async () => {
    mockFetch([json({ id: 'j' }), json({ status: 'ERROR' })]);
    const err = await llamaParse({ apiKey: 'k', sleep: async () => undefined }).parse(Buffer.from('%PDF'), 'a.pdf').catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.retryable).toBe(false);
  });

  it('treats 429/5xx as retryable and 4xx as permanent', async () => {
    mockFetch([json({ detail: 'rate' }, 429)]);
    expect((await llamaParse({ apiKey: 'k' }).parse(Buffer.from('%PDF'), 'a').catch((e) => e)).retryable).toBe(true);
    mockFetch([json({ detail: 'bad key' }, 401)]);
    expect((await llamaParse({ apiKey: 'k' }).parse(Buffer.from('%PDF'), 'a').catch((e) => e)).retryable).toBe(false);
  });
});

describe('gemini embedder', () => {
  it('batches requests (max 100), sets task type and dimensionality, and normalises vectors', async () => {
    const vec = (n: number) => Array.from({ length: 4 }, () => n);
    const calls = mockFetch([
      (c) => {
        const body = JSON.parse(String(c.init.body));
        return new Response(JSON.stringify({ embeddings: body.requests.map(() => ({ values: vec(2) })) }));
      },
      (c) => {
        const body = JSON.parse(String(c.init.body));
        return new Response(JSON.stringify({ embeddings: body.requests.map(() => ({ values: vec(3) })) }));
      },
    ]);
    const e = geminiEmbedder({ apiKey: 'g-key', model: 'gemini-embedding-001', dimensions: 4 });
    const out = await e.embedDocuments(Array.from({ length: 150 }, (_, i) => `t${i}`));
    expect(out).toHaveLength(150);
    expect(Math.hypot(...out[0]!)).toBeCloseTo(1, 6);
    const first = JSON.parse(String(calls[0]!.init.body));
    expect(first.requests).toHaveLength(100);
    expect(first.requests[0]).toMatchObject({
      model: 'models/gemini-embedding-001',
      taskType: 'RETRIEVAL_DOCUMENT',
      outputDimensionality: 4,
      content: { parts: [{ text: 't0' }] },
    });
    expect(calls[0]!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents',
    );
    expect((calls[0]!.init.headers as Record<string, string>)['x-goog-api-key']).toBe('g-key');
  });

  it('uses RETRIEVAL_QUERY for queries and rejects wrong dimensionality', async () => {
    const calls = mockFetch([json({ embeddings: [{ values: [1, 0, 0, 0] }] }), json({ embeddings: [{ values: [1, 0] }] })]);
    const e = geminiEmbedder({ apiKey: 'k', model: 'm', dimensions: 4 });
    await e.embedQuery('q');
    expect(JSON.parse(String(calls[0]!.init.body)).requests[0].taskType).toBe('RETRIEVAL_QUERY');
    await expect(e.embedQuery('q')).rejects.toThrow(/Expected 4-d/);
  });
});

describe('gemini generator', () => {
  it('sends system instruction, temperature 0, JSON schema and no tools; parses JSON output', async () => {
    const calls = mockFetch([
      json({ candidates: [{ content: { parts: [{ text: '{"abstain":false,"sentences":[{"text":"Hi.","source_ids":["S1"]}]}' }] } }] }),
    ]);
    const g = geminiGenerator({ apiKey: 'k', model: 'gemini-2.5-flash' });
    const out = await g.generate({ system: 'SYS', prompt: 'PROMPT', sources: [], question: 'q' });
    expect(out).toEqual({ abstain: false, sentences: [{ text: 'Hi.', source_ids: ['S1'] }] });
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.systemInstruction.parts[0].text).toBe('SYS');
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'PROMPT' }] }]);
    expect(body.generationConfig).toMatchObject({ temperature: 0, responseMimeType: 'application/json' });
    expect(body.tools).toBeUndefined();
  });

  it('surfaces blocked prompts and malformed output as errors', async () => {
    mockFetch([json({ promptFeedback: { blockReason: 'SAFETY' } }), json({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] })]);
    const g = geminiGenerator({ apiKey: 'k', model: 'm' });
    await expect(g.generate({ system: '', prompt: '', sources: [], question: '' })).rejects.toThrow(/blocked/);
    await expect(g.generate({ system: '', prompt: '', sources: [], question: '' })).rejects.toThrow(/malformed/);
  });
});

describe('supabase storage client', () => {
  const owner = '11111111-1111-1111-1111-111111111111';
  const path = `${owner}/22222222-2222-2222-2222-222222222222/33333333-3333-3333-3333-333333333333.pdf`;

  it('uploads with the service key and builds absolute signed URLs', async () => {
    const calls = mockFetch([json({ Key: 'x' }), json({ signedURL: `/object/sign/documents/${path}?token=abc` })]);
    const s = supabaseStorage({ url: 'https://p.supabase.co', serviceKey: 'svc', bucket: 'documents' });
    await s.put(path, Buffer.from('%PDF'), 'application/pdf');
    expect(calls[0]!.url).toBe(`https://p.supabase.co/storage/v1/object/documents/${path}`);
    expect((calls[0]!.init.headers as Record<string, string>)['x-upsert']).toBe('false');
    const url = await s.signedUrl(path, 120);
    expect(url).toBe(`https://p.supabase.co/storage/v1/object/sign/documents/${path}?token=abc`);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ expiresIn: 120 });
  });

  it('refuses paths outside the <owner>/<doc>/<version>.pdf layout', async () => {
    const s = supabaseStorage({ url: 'https://p.supabase.co', serviceKey: 'svc', bucket: 'documents' });
    await expect(s.put('../../etc/passwd', Buffer.from(''), 'x')).rejects.toThrow(/unexpected storage path/);
    await expect(s.remove([`${owner}/*`])).rejects.toThrow(/unexpected storage path/);
  });
});

import type { AbstainReason, ChatRequest, ChatResponse, Citation } from '@virallens/shared';
import type { Pool } from '../db/pool.js';
import { withUser } from '../db/tx.js';
import { notFound } from '../errors.js';
import type { GenerationSource, Providers } from '../providers/types.js';
import { buildPrompt, REPAIR_NOTE, SYSTEM_PROMPT } from './prompt.js';
import { validateAnswer } from './validate.js';

export interface ChatDeps {
  pool: Pool;
  providers: Pick<Providers, 'embedder' | 'generator'>;
  topK?: number;
  log?: (msg: string, meta?: unknown) => void;
}

export interface RetrievedChunk {
  chunk_id: string;
  document_id: string;
  version_id: string;
  document_title: string;
  version_no: number;
  page_start: number;
  page_end: number;
  section_path: string | null;
  kind: string;
  content: string;
  similarity: number;
  keyword_rank: number;
  rrf_score: number;
}

export async function retrieve(
  pool: Pool,
  userId: string,
  embedding: number[],
  question: string,
  opts: { topK: number; documentIds?: string[] },
): Promise<RetrievedChunk[]> {
  return withUser(pool, userId, async (c) => {
    const r = await c.query<RetrievedChunk>(
      'select * from app.hybrid_search($1::extensions.vector, $2, $3, $4::uuid[])',
      [`[${embedding.join(',')}]`, question, opts.topK, opts.documentIds ?? null],
    );
    return r.rows.map((row) => ({
      ...row,
      similarity: Number(row.similarity),
      keyword_rank: Number(row.keyword_rank),
      rrf_score: Number(row.rrf_score),
    }));
  });
}

const SNIPPET_CHARS = 600;

function toCitation(sourceId: string, c: RetrievedChunk): Citation {
  return {
    sourceId,
    documentId: c.document_id,
    versionId: c.version_id,
    documentTitle: c.document_title,
    versionNo: c.version_no,
    pageStart: c.page_start,
    pageEnd: c.page_end,
    sectionPath: c.section_path,
    snippet: c.content.length > SNIPPET_CHARS ? `${c.content.slice(0, SNIPPET_CHARS)}…` : c.content,
  };
}

/**
 * Retrieval-augmented answer with three independent abstention gates:
 *  1. no retrievable evidence (no documents / nothing above the relevance floor),
 *  2. the model itself abstains,
 *  3. the model's output fails mechanical citation validation (after one repair attempt).
 */
export async function answerQuestion(deps: ChatDeps, userId: string, req: ChatRequest): Promise<ChatResponse> {
  const log = deps.log ?? (() => undefined);
  const topK = deps.topK ?? 8;

  const conversationId = await withUser(deps.pool, userId, async (c) => {
    let id = req.conversationId;
    if (id) {
      const found = await c.query('select 1 from app.conversations where id = $1', [id]);
      if (found.rowCount === 0) throw notFound('Conversation');
    } else {
      const title = req.question.length > 80 ? `${req.question.slice(0, 77)}…` : req.question;
      const created = await c.query<{ id: string }>(
        'insert into app.conversations (owner_id, title) values ($1, $2) returning id',
        [userId, title],
      );
      id = created.rows[0]!.id;
    }
    await c.query(
      `insert into app.messages (conversation_id, owner_id, role, content) values ($1, $2, 'user', $3)`,
      [id, userId, req.question],
    );
    return id;
  });

  const finish = async (
    result: { abstainReason: AbstainReason } | { sentences: { text: string; sourceIds: string[] }[]; citations: Citation[] },
  ): Promise<ChatResponse> => {
    const abstained = 'abstainReason' in result;
    const sentences = abstained ? [] : result.sentences;
    const citations = abstained ? [] : result.citations;
    const content = abstained ? '' : sentences.map((s) => s.text).join(' ');
    const messageId = await withUser(deps.pool, userId, async (c) => {
      const r = await c.query<{ id: string }>(
        `insert into app.messages (conversation_id, owner_id, role, content, sentences, citations, abstained, abstain_reason)
         values ($1, $2, 'assistant', $3, $4, $5, $6, $7) returning id`,
        [
          conversationId,
          userId,
          content,
          JSON.stringify(sentences),
          JSON.stringify(citations),
          abstained,
          abstained ? result.abstainReason : null,
        ],
      );
      return r.rows[0]!.id;
    });
    return {
      conversationId,
      messageId,
      abstained,
      abstainReason: abstained ? result.abstainReason : null,
      sentences,
      citations,
    };
  };

  const queryEmbedding = await deps.providers.embedder.embedQuery(req.question);
  const chunks = await retrieve(deps.pool, userId, queryEmbedding, req.question, {
    topK,
    documentIds: req.documentIds,
  });

  if (chunks.length === 0) {
    const hasDocs = await withUser(deps.pool, userId, (c) =>
      c.query('select 1 from app.documents where active_version_id is not null and deleted_at is null limit 1'),
    );
    return finish({ abstainReason: hasDocs.rowCount ? 'no_relevant_evidence' : 'no_documents' });
  }

  const bestSimilarity = Math.max(...chunks.map((c) => c.similarity));
  const anyKeywordHit = chunks.some((c) => c.keyword_rank > 0);
  if (bestSimilarity < deps.providers.embedder.relevanceFloor && !anyKeywordHit) {
    log('abstain: below relevance floor', { bestSimilarity });
    return finish({ abstainReason: 'no_relevant_evidence' });
  }

  const sources: GenerationSource[] = chunks.map((c, i) => ({
    id: `S${i + 1}`,
    documentTitle: c.document_title,
    pageStart: c.page_start,
    pageEnd: c.page_end,
    sectionPath: c.section_path,
    content: c.content,
  }));
  const byId = new Map(sources.map((s, i) => [s.id, chunks[i]!]));
  const sourceText = new Map(
    sources.map((s) => [s.id, [s.documentTitle, s.sectionPath ?? '', s.content].join('\n')]),
  );
  const prompt = buildPrompt(req.question, sources);

  let validation;
  try {
    let raw = await deps.providers.generator.generate({ system: SYSTEM_PROMPT, prompt, sources, question: req.question });
    validation = validateAnswer(raw, sourceText);
    if (validation.kind === 'invalid') {
      log('invalid model answer, retrying once', { reason: validation.reason });
      raw = await deps.providers.generator.generate({
        system: SYSTEM_PROMPT,
        prompt: prompt + REPAIR_NOTE,
        sources,
        question: req.question,
      });
      validation = validateAnswer(raw, sourceText);
    }
  } catch (err) {
    log('generation failed', { error: (err as Error).message });
    return finish({ abstainReason: 'generation_failed' });
  }

  if (validation.kind === 'abstain') return finish({ abstainReason: 'model_abstained' });
  if (validation.kind === 'invalid') return finish({ abstainReason: 'invalid_citations' });

  const order: string[] = [];
  for (const s of validation.sentences) for (const id of s.sourceIds) if (!order.includes(id)) order.push(id);
  const citations = order.map((id) => toCitation(id, byId.get(id)!));
  return finish({ sentences: validation.sentences, citations });
}

import { z } from 'zod';

/** Lifecycle of a single immutable document version. */
export const VersionStatus = z.enum(['queued', 'processing', 'ready', 'failed']);
export type VersionStatus = z.infer<typeof VersionStatus>;

export const DocumentVersionDto = z.object({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
  versionNo: z.number().int().positive(),
  status: VersionStatus,
  pageCount: z.number().int().nullable(),
  injectionFlags: z.array(z.string()),
  error: z.string().nullable(),
  createdAt: z.string(),
  isActive: z.boolean(),
});
export type DocumentVersionDto = z.infer<typeof DocumentVersionDto>;

export const DocumentDto = z.object({
  id: z.string().uuid(),
  title: z.string(),
  activeVersionId: z.string().uuid().nullable(),
  createdAt: z.string(),
  deleting: z.boolean(),
  versions: z.array(DocumentVersionDto),
});
export type DocumentDto = z.infer<typeof DocumentDto>;

export const ChatRequest = z.object({
  question: z.string().trim().min(1, 'Question is required').max(2000, 'Question is too long'),
  conversationId: z.string().uuid().optional(),
  /** Optional restriction of retrieval to a subset of the user's documents. */
  documentIds: z.array(z.string().uuid()).max(50).optional(),
});
export type ChatRequest = z.infer<typeof ChatRequest>;

export const Citation = z.object({
  sourceId: z.string(),
  documentId: z.string().uuid(),
  versionId: z.string().uuid(),
  documentTitle: z.string(),
  versionNo: z.number().int(),
  pageStart: z.number().int(),
  pageEnd: z.number().int(),
  sectionPath: z.string().nullable(),
  snippet: z.string(),
});
export type Citation = z.infer<typeof Citation>;

export const AnswerSentence = z.object({
  text: z.string(),
  sourceIds: z.array(z.string()),
});
export type AnswerSentence = z.infer<typeof AnswerSentence>;

export const AbstainReason = z.enum([
  'no_documents',
  'no_relevant_evidence',
  'model_abstained',
  'invalid_citations',
  'generation_failed',
]);
export type AbstainReason = z.infer<typeof AbstainReason>;

export const ChatResponse = z.object({
  conversationId: z.string().uuid(),
  messageId: z.string().uuid(),
  abstained: z.boolean(),
  abstainReason: AbstainReason.nullable(),
  sentences: z.array(AnswerSentence),
  citations: z.array(Citation),
});
export type ChatResponse = z.infer<typeof ChatResponse>;

export const ApiError = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type ApiError = z.infer<typeof ApiError>;

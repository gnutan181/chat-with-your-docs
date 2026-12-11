'use client';
import {
  ChatResponse,
  DocumentDto,
  type ChatRequest,
  type Citation,
} from '@virallens/shared';
import { z } from 'zod';
import { env } from './env';
import { supabase } from './supabase';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
  }
}

async function token(): Promise<string> {
  const { data } = await supabase().auth.getSession();
  const t = data.session?.access_token;
  if (!t) throw new ApiError('Your session has expired. Please sign in again.', 401, 'unauthenticated');
  return t;
}

async function request<T>(path: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${env.apiUrl}${path}`, {
      ...init,
      headers: { ...(init.headers ?? {}), Authorization: `Bearer ${await token()}` },
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('Cannot reach the server. Check your connection and try again.', 0, 'network');
  }
  if (res.status === 204) return schema.parse(undefined);
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) await supabase().auth.signOut();
    const err = body?.error;
    throw new ApiError(err?.message ?? `Request failed (${res.status})`, res.status, err?.code ?? 'error');
  }
  return schema.parse(body);
}

const json = (body: unknown): RequestInit => ({
  body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json' },
});

export const MessageDto = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  sentences: z.array(z.object({ text: z.string(), sourceIds: z.array(z.string()) })),
  citations: z.array(z.any()) as z.ZodType<Citation[]>,
  abstained: z.boolean(),
  abstainReason: z.string().nullable(),
  redacted: z.boolean(),
  createdAt: z.string(),
});
export type MessageDto = z.infer<typeof MessageDto>;

const ConversationSummary = z.object({ id: z.string(), title: z.string(), createdAt: z.string() });
export type ConversationSummary = z.infer<typeof ConversationSummary>;

export const api = {
  listDocuments: () =>
    request('/api/documents', { method: 'GET' }, z.object({ documents: z.array(DocumentDto) })).then((r) => r.documents),

  getDocument: (id: string) =>
    request(`/api/documents/${id}`, { method: 'GET' }, z.object({ document: DocumentDto })).then((r) => r.document),

  upload: (file: File, documentId?: string) => {
    const form = new FormData();
    form.append('file', file);
    const path = documentId ? `/api/documents/${documentId}/versions` : '/api/documents';
    return request(path, { method: 'POST', body: form }, z.object({ document: DocumentDto })).then((r) => r.document);
  },

  rename: (id: string, title: string) =>
    request(`/api/documents/${id}`, { method: 'PATCH', ...json({ title }) }, z.object({ document: DocumentDto })),

  deleteDocument: (id: string) =>
    request(`/api/documents/${id}`, { method: 'DELETE' }, z.object({ status: z.string() })),

  fileUrl: (documentId: string, versionId: string) =>
    request(
      `/api/documents/${documentId}/versions/${versionId}/file`,
      { method: 'GET' },
      z.object({ url: z.string().url(), expiresIn: z.number() }),
    ),

  chat: (body: ChatRequest) => request('/api/chat', { method: 'POST', ...json(body) }, ChatResponse),

  conversations: () =>
    request('/api/conversations', { method: 'GET' }, z.object({ conversations: z.array(ConversationSummary) })).then(
      (r) => r.conversations,
    ),

  conversation: (id: string) =>
    request(
      `/api/conversations/${id}`,
      { method: 'GET' },
      z.object({ conversation: z.object({ id: z.string(), title: z.string() }), messages: z.array(MessageDto) }),
    ),

  deleteConversation: (id: string) => request(`/api/conversations/${id}`, { method: 'DELETE' }, z.undefined()),

  health: async (): Promise<{ providers: 'real' | 'fake' } | null> => {
    try {
      const res = await fetch(`${env.apiUrl}/health`);
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  },
};

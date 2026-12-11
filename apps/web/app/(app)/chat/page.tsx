'use client';
import type { Citation, DocumentDto } from '@virallens/shared';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { SourceViewer } from '@/components/SourceViewer';
import { api, ApiError, type ConversationSummary, type MessageDto } from '@/lib/api';

const ABSTAIN_TEXT: Record<string, string> = {
  no_documents: 'You don’t have any processed documents yet. Upload a PDF on the Documents page first.',
  no_relevant_evidence: 'I couldn’t find information about this in your documents, so I won’t guess.',
  model_abstained: 'Your documents don’t contain enough information to answer this confidently.',
  invalid_citations: 'I couldn’t produce an answer that is fully supported by your documents, so I’m not giving one.',
  generation_failed: 'The answering service is unavailable right now. Please try again in a moment.',
};

export default function ChatPage() {
  return (
    <Suspense fallback={null}>
      <Chat />
    </Suspense>
  );
}

function Chat() {
  const params = useSearchParams();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [docs, setDocs] = useState<DocumentDto[]>([]);
  const [scope, setScope] = useState<string[]>(() => (params.get('doc') ? [params.get('doc')!] : []));
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ citation: Citation; index: number } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(() => api.conversations().then(setConversations).catch(() => undefined), []);

  useEffect(() => {
    void loadConversations();
    api
      .listDocuments()
      .then((d) => setDocs(d.filter((x) => x.activeVersionId && !x.deleting)))
      .catch(() => undefined);
  }, [loadConversations]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  async function openConversation(id: string) {
    setError(null);
    setViewing(null);
    try {
      const r = await api.conversation(id);
      setConversationId(id);
      setMessages(r.messages);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open the conversation.');
    }
  }

  function newChat() {
    setConversationId(null);
    setMessages([]);
    setViewing(null);
    setError(null);
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const q = question.trim();
    if (!q || sending) return;
    setError(null);
    setSending(true);
    setQuestion('');
    const optimistic: MessageDto = {
      id: `local-${Date.now()}`,
      role: 'user',
      content: q,
      sentences: [],
      citations: [],
      abstained: false,
      abstainReason: null,
      redacted: false,
      createdAt: new Date().toISOString(),
    };
    setMessages((m) => [...m, optimistic]);
    try {
      const res = await api.chat({
        question: q,
        conversationId: conversationId ?? undefined,
        documentIds: scope.length ? scope : undefined,
      });
      setMessages((m) => [
        ...m,
        {
          id: res.messageId,
          role: 'assistant',
          content: res.sentences.map((s) => s.text).join(' '),
          sentences: res.sentences,
          citations: res.citations,
          abstained: res.abstained,
          abstainReason: res.abstainReason,
          redacted: false,
          createdAt: new Date().toISOString(),
        },
      ]);
      if (!conversationId) {
        setConversationId(res.conversationId);
        void loadConversations();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setMessages((m) => m.filter((x) => x.id !== optimistic.id));
      setQuestion(q);
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  async function removeConversation(id: string) {
    await api.deleteConversation(id).catch(() => undefined);
    if (id === conversationId) newChat();
    void loadConversations();
  }

  return (
    <div className="flex h-full">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex" aria-label="Conversations">
        <div className="p-3">
          <button onClick={newChat} className="w-full rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800">
            New chat
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 text-sm">
          {conversations.map((c) => (
            <li key={c.id} className="group flex items-center">
              <button
                onClick={() => openConversation(c.id)}
                className={`min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left ${c.id === conversationId ? 'bg-slate-100 font-medium' : 'hover:bg-slate-50'}`}
                title={c.title}
              >
                {c.title}
              </button>
              <button
                onClick={() => removeConversation(c.id)}
                className="invisible rounded px-1.5 text-slate-400 hover:text-red-600 group-hover:visible"
                aria-label={`Delete conversation ${c.title}`}
              >
                ✕
              </button>
            </li>
          ))}
          {conversations.length === 0 && <li className="px-2 py-1.5 text-slate-400">No conversations yet</li>}
        </ul>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col" aria-label="Chat">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2">
          <select
            className="rounded-md border border-slate-300 px-2 py-1 text-sm lg:hidden"
            value={conversationId ?? ''}
            onChange={(e) => (e.target.value ? openConversation(e.target.value) : newChat())}
            aria-label="Conversation"
          >
            <option value="">New chat</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <span className="text-xs text-slate-500">Search in:</span>
          <ScopeChip active={scope.length === 0} onClick={() => setScope([])}>
            All documents
          </ScopeChip>
          {docs.map((d) => (
            <ScopeChip
              key={d.id}
              active={scope.includes(d.id)}
              onClick={() => setScope((s) => (s.includes(d.id) ? s.filter((x) => x !== d.id) : [...s, d.id]))}
            >
              {d.title}
            </ScopeChip>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6" data-testid="messages">
          <div className="mx-auto max-w-3xl space-y-5">
            {messages.length === 0 && (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
                <p className="font-medium text-slate-900">Ask anything about your documents.</p>
                <p className="mt-1">
                  Every answer cites the exact pages it came from. If your documents don’t contain the answer, you’ll be told,
                  not given a guess.
                </p>
                {docs.length === 0 && (
                  <p className="mt-3">
                    No processed documents yet.{' '}
                    <Link href="/documents" className="font-medium text-indigo-600 hover:underline">
                      Upload a PDF
                    </Link>
                    .
                  </p>
                )}
              </div>
            )}
            {messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="flex justify-end">
                  <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-sm text-white">
                    {m.content}
                  </p>
                </div>
              ) : (
                <AssistantMessage key={m.id} message={m} onCite={(citation, index) => setViewing({ citation, index })} />
              ),
            )}
            {sending && (
              <p className="text-sm text-slate-500" role="status">
                Searching your documents…
              </p>
            )}
            <div ref={bottom} />
          </div>
        </div>

        <form onSubmit={send} className="border-t border-slate-200 bg-white p-3">
          {error && (
            <p role="alert" className="mx-auto mb-2 max-w-3xl rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              maxLength={2000}
              placeholder="Ask a question about your documents…"
              aria-label="Question"
              className="min-h-[2.75rem] flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
            />
            <button
              type="submit"
              disabled={sending || !question.trim()}
              className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Ask
            </button>
          </div>
        </form>
      </section>

      {viewing && <SourceViewer citation={viewing.citation} index={viewing.index} onClose={() => setViewing(null)} />}
    </div>
  );
}

function ScopeChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`max-w-[12rem] truncate rounded-full border px-2.5 py-0.5 text-xs ${active ? 'border-indigo-600 bg-indigo-50 text-indigo-700' : 'border-slate-300 text-slate-600 hover:bg-slate-50'}`}
    >
      {children}
    </button>
  );
}

function AssistantMessage({ message, onCite }: { message: MessageDto; onCite: (c: Citation, index: number) => void }) {
  if (message.redacted) {
    return <p className="text-sm italic text-slate-400">{message.content}</p>;
  }
  if (message.abstained) {
    return (
      <div className="max-w-[85%] rounded-2xl rounded-bl-sm border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="abstention">
        <p className="font-medium">No answer</p>
        <p className="mt-0.5">{ABSTAIN_TEXT[message.abstainReason ?? ''] ?? ABSTAIN_TEXT.model_abstained}</p>
      </div>
    );
  }
  const numberOf = new Map(message.citations.map((c, i) => [c.sourceId, i + 1]));
  return (
    <div className="max-w-[92%] rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-4 py-3 text-sm shadow-sm" data-testid="answer">
      {/* Plain text only: model output is never rendered as HTML or markdown. */}
      <p className="leading-relaxed">
        {message.sentences.map((s, i) => (
          <span key={i}>
            {s.text}
            {s.sourceIds.map((id) => {
              const n = numberOf.get(id);
              const c = message.citations.find((x) => x.sourceId === id);
              return n && c ? (
                <button
                  key={id}
                  onClick={() => onCite(c, n)}
                  className="mx-0.5 align-super text-[0.7rem] font-semibold text-indigo-600 hover:underline"
                  aria-label={`Open source ${n}: ${c.documentTitle}, page ${c.pageStart}`}
                >
                  [{n}]
                </button>
              ) : null;
            })}{' '}
          </span>
        ))}
      </p>
      {message.citations.length > 0 && (
        <div className="mt-3 border-t border-slate-100 pt-2">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Sources</p>
          <ul className="mt-1 space-y-1">
            {message.citations.map((c, i) => (
              <li key={c.sourceId}>
                <button
                  onClick={() => onCite(c, i + 1)}
                  className="w-full truncate rounded px-1 py-0.5 text-left text-xs text-slate-600 hover:bg-slate-50 hover:text-indigo-700"
                  data-testid="citation"
                >
                  <span className="font-semibold text-indigo-600">[{i + 1}]</span> {c.documentTitle} · v{c.versionNo} · p.{' '}
                  {c.pageStart === c.pageEnd ? c.pageStart : `${c.pageStart}–${c.pageEnd}`}
                  {c.sectionPath ? ` · ${c.sectionPath}` : ''}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

import { ChatRequest } from '@virallens/shared';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Pool } from '../db/pool.js';
import { withUser } from '../db/tx.js';
import { notFound } from '../errors.js';
import { currentUser } from '../middleware/auth.js';
import { answerQuestion, type ChatDeps } from '../rag/chat.js';

const IdParam = z.string().uuid({ message: 'Invalid id' });

export function conversationsRouter(deps: ChatDeps & { pool: Pool; chatLimiter?: RequestHandler }) {
  const r = Router();
  const limiter: RequestHandler = deps.chatLimiter ?? ((_req, _res, next) => next());

  r.post('/chat', limiter, async (req, res) => {
    const user = currentUser(req);
    const body = ChatRequest.parse(req.body);
    res.json(await answerQuestion(deps, user.id, body));
  });

  r.get('/conversations', async (req, res) => {
    const user = currentUser(req);
    const rows = await withUser(deps.pool, user.id, (c) =>
      c.query<{ id: string; title: string; created_at: Date }>(
        'select id, title, created_at from app.conversations order by created_at desc limit 100',
      ),
    );
    res.json({
      conversations: rows.rows.map((c) => ({ id: c.id, title: c.title, createdAt: new Date(c.created_at).toISOString() })),
    });
  });

  r.get('/conversations/:id', async (req, res) => {
    const user = currentUser(req);
    const id = IdParam.parse(req.params.id);
    const result = await withUser(deps.pool, user.id, async (c) => {
      const conv = await c.query<{ id: string; title: string }>('select id, title from app.conversations where id = $1', [id]);
      if (!conv.rows[0]) throw notFound('Conversation');
      const msgs = await c.query(
        `select id, role, content, sentences, citations, abstained, abstain_reason, redacted, created_at
           from app.messages where conversation_id = $1 order by created_at, id`,
        [id],
      );
      return { conversation: conv.rows[0], messages: msgs.rows };
    });
    res.json({
      conversation: result.conversation,
      messages: result.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        sentences: m.sentences,
        citations: m.citations,
        abstained: m.abstained,
        abstainReason: m.abstain_reason,
        redacted: m.redacted,
        createdAt: new Date(m.created_at).toISOString(),
      })),
    });
  });

  r.delete('/conversations/:id', async (req, res) => {
    const user = currentUser(req);
    const id = IdParam.parse(req.params.id);
    const d = await withUser(deps.pool, user.id, (c) => c.query('delete from app.conversations where id = $1', [id]));
    if (d.rowCount === 0) throw notFound('Conversation');
    res.status(204).end();
  });

  return r;
}

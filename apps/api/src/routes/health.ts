import { Router } from 'express';
import type { Pool } from '../db/pool.js';

export function healthRouter(pool: Pool, providers: 'real' | 'fake') {
  const r = Router();
  r.get('/health', async (_req, res) => {
    try {
      await pool.query('select 1');
      res.json({ status: 'ok', db: 'ok', providers });
    } catch {
      res.status(503).json({ status: 'degraded', db: 'unreachable', providers });
    }
  });
  return r;
}

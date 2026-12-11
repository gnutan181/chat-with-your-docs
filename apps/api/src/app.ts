import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { TokenVerifier } from './auth/jwt.js';
import type { Pool } from './db/pool.js';
import { errorHandler } from './errors.js';
import { currentUser, requireAuth } from './middleware/auth.js';
import type { AppProviders } from './providers/index.js';
import { conversationsRouter } from './routes/conversations.js';
import { documentsRouter } from './routes/documents.js';
import { localFilesRouter } from './routes/files.js';
import { healthRouter } from './routes/health.js';

export interface AppDeps {
  pool: Pool;
  verifier: TokenVerifier;
  providers: AppProviders;
  corsOrigin: string;
  maxUploadBytes?: number;
  /** Requests per minute per user; set high in tests. */
  chatRateLimit?: number;
  uploadRateLimit?: number;
  log?: (msg: string, err?: unknown) => void;
}

function perUserLimiter(limitPerWindow: number, windowMs: number) {
  return rateLimit({
    windowMs,
    limit: limitPerWindow,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => currentUser(req).id,
    handler: (_req, res) => {
      res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests, slow down a little.' } });
    },
  });
}

export function createApp(deps: AppDeps) {
  const log = deps.log ?? ((msg, err) => console.error(msg, err));
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin: deps.corsOrigin.split(',').map((s) => s.trim()),
      allowedHeaders: ['Authorization', 'Content-Type'],
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  app.use(healthRouter(deps.pool, deps.providers.mode));
  if (deps.providers.localStorage) app.use(localFilesRouter(deps.providers.localStorage, deps.corsOrigin));

  const api = express.Router();
  api.use(requireAuth(deps.verifier));
  api.get('/me', (req, res) => {
    const user = currentUser(req);
    res.json({ id: user.id, email: user.email });
  });
  api.use(
    documentsRouter({
      pool: deps.pool,
      storage: deps.providers.storage,
      maxUploadBytes: deps.maxUploadBytes ?? 25 * 1024 * 1024,
      uploadLimiter: perUserLimiter(deps.uploadRateLimit ?? 20, 10 * 60_000),
    }),
  );
  api.use(
    conversationsRouter({
      pool: deps.pool,
      providers: deps.providers,
      chatLimiter: perUserLimiter(deps.chatRateLimit ?? 20, 60_000),
      log: (msg, meta) => console.info(msg, meta),
    }),
  );
  app.use('/api', api);

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found' } });
  });
  app.use(errorHandler(log));
  return app;
}

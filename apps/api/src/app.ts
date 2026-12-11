import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { TokenVerifier } from './auth/jwt.js';
import type { Pool } from './db/pool.js';
import { errorHandler } from './errors.js';
import { currentUser, requireAuth } from './middleware/auth.js';
import { healthRouter } from './routes/health.js';

export interface AppDeps {
  pool: Pool;
  verifier: TokenVerifier;
  corsOrigin: string;
  log?: (msg: string, err?: unknown) => void;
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

  app.use(healthRouter(deps.pool));

  const api = express.Router();
  api.use(requireAuth(deps.verifier));
  api.get('/me', (req, res) => {
    const user = currentUser(req);
    res.json({ id: user.id, email: user.email });
  });
  app.use('/api', api);

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found' } });
  });
  app.use(errorHandler(log));
  return app;
}

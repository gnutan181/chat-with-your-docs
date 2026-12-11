import { createSupabaseVerifier } from './auth/jwt.js';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { buildProviders } from './providers/index.js';
import { startWorkers } from './workers.js';

function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  const pool = createPool(config.DATABASE_URL, config.DATABASE_SSL);
  const providers = buildProviders(config);
  const verifier = createSupabaseVerifier({
    supabaseUrl: config.SUPABASE_URL,
    hsSecret: config.SUPABASE_JWT_SECRET,
  });
  const app = createApp({
    pool,
    verifier,
    providers,
    corsOrigin: config.CORS_ORIGIN,
    maxUploadBytes: config.MAX_UPLOAD_MB * 1024 * 1024,
  });
  const stopWorkers = config.RUN_WORKERS
    ? startWorkers({
        pool,
        providers,
        storage: providers.storage,
        maxPages: config.MAX_PAGES,
        log: (msg, meta) => console.info(msg, meta),
      })
    : () => undefined;
  const server = app.listen(config.PORT, () => {
    console.log(`api listening on :${config.PORT} (providers=${config.PROVIDERS}, workers=${config.RUN_WORKERS})`);
  });
  const shutdown = () => {
    stopWorkers();
    server.close(() => void pool.end().then(() => process.exit(0)));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main();

import { createSupabaseVerifier } from './auth/jwt.js';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createPool } from './db/pool.js';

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
  const verifier = createSupabaseVerifier({
    supabaseUrl: config.SUPABASE_URL,
    hsSecret: config.SUPABASE_JWT_SECRET,
  });
  const app = createApp({ pool, verifier, corsOrigin: config.CORS_ORIGIN });
  const server = app.listen(config.PORT, () => {
    console.log(`api listening on :${config.PORT} (providers=${config.PROVIDERS})`);
  });
  const shutdown = () => {
    server.close(() => void pool.end().then(() => process.exit(0)));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main();

import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  SUPABASE_URL: 'https://proj.supabase.co',
};

describe('loadConfig', () => {
  it('names every missing credential when real providers are configured', () => {
    expect(() => loadConfig({ ...base })).toThrow(ConfigError);
    try {
      loadConfig({ ...base });
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain('GEMINI_API_KEY');
      expect(msg).toContain('LLAMA_CLOUD_API_KEY');
      expect(msg).toContain('SUPABASE_SERVICE_ROLE_KEY');
    }
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => loadConfig({ SUPABASE_URL: base.SUPABASE_URL, PROVIDERS: 'fake' })).toThrow(/DATABASE_URL/);
  });

  it('accepts fake providers outside production and applies defaults', () => {
    const cfg = loadConfig({ ...base, PROVIDERS: 'fake' });
    expect(cfg.PORT).toBe(4000);
    expect(cfg.EMBEDDING_DIMENSIONS).toBe(768);
    expect(cfg.RUN_WORKERS).toBe(true);
  });

  it('refuses fake providers in production', () => {
    expect(() => loadConfig({ ...base, PROVIDERS: 'fake', NODE_ENV: 'production' })).toThrow(/not allowed in production/);
  });
});

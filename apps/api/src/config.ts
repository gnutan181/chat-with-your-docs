import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

/**
 * Environment contract. Validated once at startup; the process refuses to start and
 * names every missing or invalid variable rather than failing later at request time.
 */
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().url(),
    DATABASE_SSL: bool.default(false),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:3000'),

    SUPABASE_URL: z.string().url(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
    /** Legacy HS256 secret. Projects using asymmetric JWT signing keys use JWKS instead. */
    SUPABASE_JWT_SECRET: z.string().min(1).optional(),
    STORAGE_BUCKET: z.string().default('documents'),

    /** `real` calls Gemini/LlamaParse/Supabase Storage. `fake` is for local dev + tests only. */
    PROVIDERS: z.enum(['real', 'fake']).default('real'),
    GEMINI_API_KEY: z.string().min(1).optional(),
    LLAMA_CLOUD_API_KEY: z.string().min(1).optional(),
    JINA_API_KEY: z.string().min(1).optional(),
    LLAMA_CLOUD_BASE_URL: z.string().url().default('https://api.cloud.llamaindex.ai'),
    JINA_EMBEDDING_MODEL: z.string().default('jina-embeddings-v3'),
    GEMINI_CHAT_MODEL: z.string().default('gemini-3.5-flash-lite'),
    EMBEDDING_DIMENSIONS: z.coerce.number().int().default(768),

    /** Minimum cosine similarity of the best hit before the LLM is even consulted. */
    MIN_RELEVANCE: z.coerce.number().min(0).max(1).optional(),
    MAX_PAGES: z.coerce.number().int().positive().default(500),
    /** Public base URL of this API (local storage signed URLs). */
    API_PUBLIC_URL: z.string().url().default('http://localhost:4000'),
    LOCAL_STORAGE_DIR: z.string().default('.uploads'),
    MAX_UPLOAD_MB: z.coerce.number().positive().max(100).default(25),
    RUN_WORKERS: bool.default(true),
  })
  .superRefine((env, ctx) => {
    if (env.PROVIDERS === 'real') {
      for (const key of ['GEMINI_API_KEY', 'JINA_API_KEY', 'LLAMA_CLOUD_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required when PROVIDERS=real` });
        }
      }
    }
    if (env.NODE_ENV === 'production' && env.PROVIDERS === 'fake') {
      ctx.addIssue({ code: 'custom', path: ['PROVIDERS'], message: 'fake providers are not allowed in production' });
    }
  });

export type Config = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new ConfigError(`Invalid environment configuration:\n${details}`);
  }
  return parsed.data;
}

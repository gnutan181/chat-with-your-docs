import type { Config } from '../config.js';
import { geminiGenerator } from './gemini.js';
import { jinaEmbedder } from './jina.js';
import { llamaParse } from './llamaparse.js';
import { supabaseStorage } from './storage.js';
import type { Providers } from './types.js';

export type AppProviders = Providers;

export function buildProviders(config: Config): AppProviders {
  // loadConfig() guarantees these credentials are present.
  const required = (v: string | undefined, name: string) => {
    if (!v) throw new Error(`${name} is required`);
    return v;
  };
  return {
    parser: llamaParse({
      apiKey: required(config.LLAMA_CLOUD_API_KEY, 'LLAMA_CLOUD_API_KEY'),
      baseUrl: config.LLAMA_CLOUD_BASE_URL,
    }),
    embedder: jinaEmbedder({
      apiKey: required(config.JINA_API_KEY, 'JINA_API_KEY'),
      model: config.JINA_EMBEDDING_MODEL,
      dimensions: config.EMBEDDING_DIMENSIONS,
      relevanceFloor: config.MIN_RELEVANCE,
    }),
    generator: geminiGenerator({
      apiKey: required(config.GEMINI_API_KEY, 'GEMINI_API_KEY'),
      model: config.GEMINI_CHAT_MODEL,
    }),
    storage: supabaseStorage({
      url: config.SUPABASE_URL,
      serviceKey: required(config.SUPABASE_SERVICE_ROLE_KEY, 'SUPABASE_SERVICE_ROLE_KEY'),
      bucket: config.STORAGE_BUCKET,
    }),
  };
}

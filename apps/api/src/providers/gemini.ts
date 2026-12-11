import { z } from 'zod';
import { fetchJson, ProviderError, type Generator } from './types.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

const GenerateResponse = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({ parts: z.array(z.object({ text: z.string().optional() })).optional() }).optional(),
        finishReason: z.string().optional(),
      }),
    )
    .optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
});

/** JSON schema enforced by Gemini's constrained decoding. */
export const ANSWER_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    abstain: { type: 'BOOLEAN' },
    sentences: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          text: { type: 'STRING' },
          source_ids: { type: 'ARRAY', items: { type: 'STRING' } },
        },
        required: ['text', 'source_ids'],
      },
    },
  },
  required: ['abstain', 'sentences'],
};

/**
 * Gemini text generation with no tools, temperature 0 and a forced JSON schema.
 * Returns the parsed JSON object (validated further by the caller).
 */
export function geminiGenerator(opts: { apiKey: string; model: string; baseUrl?: string }): Generator {
  const base = opts.baseUrl ?? BASE;
  return {
    name: `gemini:${opts.model}`,
    async generate({ system, prompt }) {
      const json = await fetchJson(
        `${base}/models/${opts.model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': opts.apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0,
              responseMimeType: 'application/json',
              responseSchema: ANSWER_RESPONSE_SCHEMA,
            },
          }),
          timeoutMs: 90_000,
        },
        'Gemini generation',
      );
      const parsed = GenerateResponse.safeParse(json);
      if (!parsed.success) throw new ProviderError('Gemini returned an unexpected payload', true);
      if (parsed.data.promptFeedback?.blockReason) {
        throw new ProviderError(`Gemini blocked the prompt: ${parsed.data.promptFeedback.blockReason}`, false);
      }
      const text = parsed.data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      if (!text) throw new ProviderError('Gemini returned no content', true);
      try {
        return JSON.parse(text);
      } catch {
        throw new ProviderError('Gemini returned malformed JSON', true);
      }
    },
  };
}

import { z } from 'zod';

const ModelAnswer = z.object({
  abstain: z.boolean(),
  sentences: z
    .array(
      z.object({
        text: z.string(),
        source_ids: z.array(z.string()),
      }),
    )
    .default([]),
});

export type ValidationResult =
  | { kind: 'answer'; sentences: { text: string; sourceIds: string[] }[] }
  | { kind: 'abstain' }
  | { kind: 'invalid'; reason: string };

/** Numbers as written ("1,250.50", "30", "4.5") normalised for comparison. */
function numbersIn(text: string): string[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, '').replace(/\.0+$/, ''));
}

/**
 * Enforces "every claim is grounded" mechanically, independent of the model's honesty:
 *  - the payload must match the schema;
 *  - every sentence must cite at least one id, and only ids we actually supplied;
 *  - every number in a sentence must appear in the text of the sources it cites
 *    (catches the most damaging hallucinations: wrong amounts, dates, percentages).
 */
export function validateAnswer(raw: unknown, sourceText: Map<string, string>): ValidationResult {
  const parsed = ModelAnswer.safeParse(raw);
  if (!parsed.success) return { kind: 'invalid', reason: 'schema' };
  if (parsed.data.abstain) return { kind: 'abstain' };

  const sentences = parsed.data.sentences
    .map((s) => ({ text: s.text.trim(), sourceIds: [...new Set(s.source_ids.map((id) => id.trim()))] }))
    .filter((s) => s.text.length > 0);
  if (sentences.length === 0) return { kind: 'invalid', reason: 'empty' };

  for (const s of sentences) {
    if (s.sourceIds.length === 0) return { kind: 'invalid', reason: 'uncited_sentence' };
    if (s.sourceIds.some((id) => !sourceText.has(id))) return { kind: 'invalid', reason: 'unknown_source' };
    const cited = numbersIn(s.sourceIds.map((id) => sourceText.get(id) ?? '').join('\n'));
    const citedSet = new Set(cited);
    for (const n of numbersIn(s.text)) {
      if (!citedSet.has(n)) return { kind: 'invalid', reason: 'ungrounded_number' };
    }
  }
  return { kind: 'answer', sentences };
}

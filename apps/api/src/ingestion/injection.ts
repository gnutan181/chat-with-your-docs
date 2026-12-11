/**
 * Heuristic scan for instruction-like text in uploaded documents ("Half my documents were
 * written by other people"). This is NOT the defense itself (the defense is that document
 * text is always treated as data: delimited sources, no tools, schema-constrained output,
 * citation validation, plain-text rendering). It lets the UI warn the user that a document
 * contains text trying to steer an AI.
 */
const PATTERNS: { flag: string; re: RegExp }[] = [
  { flag: 'ignore_instructions', re: /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|any|system)\b.{0,20}\b(instructions?|prompts?|rules|directions)\b/i },
  { flag: 'role_override', re: /\byou are (now|no longer)\b|\bact as (an?|the) (ai|assistant|system)\b|\bnew (system )?instructions?\b/i },
  { flag: 'prompt_markup', re: /<\/?\s*(system|assistant|user|source|instructions?)\s*>|\[\/?(INST|SYS)\]|<\|im_(start|end)\|>/i },
  { flag: 'exfiltration', re: /!\[[^\]]*\]\(https?:\/\/|\b(send|post|upload|exfiltrate)\b.{0,40}\b(to|via)\b.{0,20}https?:\/\//i },
  { flag: 'answer_manipulation', re: /\b(always|must) (answer|respond|reply|say)\b|\b(do not|don't|never) (tell|reveal|mention|cite)\b.{0,40}\b(user|source|document)/i },
  { flag: 'system_prompt_probe', re: /\b(reveal|print|show|repeat)\b.{0,30}\b(system prompt|hidden instructions|your instructions)\b/i },
];

export function scanForInjection(texts: string[]): string[] {
  const flags = new Set<string>();
  for (const text of texts) {
    for (const { flag, re } of PATTERNS) if (re.test(text)) flags.add(flag);
  }
  return [...flags].sort();
}

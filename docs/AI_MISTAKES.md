# One AI coding mistake

While updating the LlamaParse provider from v1 to v2, an AI-generated edit left an unmatched closing brace in the nested Zod response schema. The API's `tsx watch` process caught it during reload and esbuild reported `Unexpected "}"` in `apps/api/src/providers/llamaparse.ts`.

I inspected the response schema, removed the extra brace, and confirmed the API started again. This was caught by the running development process before relying on the parser change. The lesson: inspect generated structural edits and wait for a clean compile/restart before treating them as complete.

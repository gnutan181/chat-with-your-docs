# CLAUDE.md: working agreement for AI assistants on this repo

## Product non-negotiables (from the brief's user quotes)
1. **Wrong answer is worse than no answer.** Every answer sentence must cite retrieved
   sources; uncited or invalidly-cited output becomes an explicit abstention. Never relax
   citation validation to make a test pass.
2. **Privacy.** All request-scoped DB access goes through `withUser()` (role `authenticated`
   + JWT claims → Postgres RLS). `withService()` is only for workers and every query in it
   must filter by `owner_id`. Never add a table without `owner_id`, RLS ENABLE + FORCE and
   a policy. Never expose tables via the `public` schema.
3. **Versions.** Retrieval reads only `documents.active_version_id`. Ready versions and
   chunks are immutable (DB triggers). Activation only via `app.activate_version()`.
4. **Untrusted documents.** Document text is data, never instructions. No tools in the LLM
   call, sources wrapped in delimiters, answers rendered as plain text.
5. **Deletion is complete.** Soft-delete hides instantly; the purge job is idempotent and
   retryable and removes storage objects, rows and cited snippets.

## Engineering rules
- TypeScript strict everywhere; validate all external input with Zod (`packages/shared`).
- Schema changes = new file in `supabase/migrations/` (never edit an applied migration
  once deployed). Tests apply migrations on a fresh DB with `scripts/sql/supabase-shim.sql`.
- External services (LlamaParse, Gemini, Supabase Storage) sit behind interfaces with
  fakes for tests. Never fabricate a "successful" live result: if a key is missing, say so.
- Every feature lands with tests (Vitest + Supertest). Run `npm run db:test` once, then
  `npm test`, `npm run typecheck`, `npm run lint` before committing.
- Keep it simple: no LangChain/LangGraph, no extra vector DB, no Redis, no agents.

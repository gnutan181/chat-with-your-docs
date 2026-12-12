# ViralLens: Chat With Your Documents

Upload PDFs, ask questions about their contents, and get answers with page-level citations. The API stores documents in Supabase, parses them with LlamaParse, embeds chunks with Jina, and uses Gemini to draft grounded answers.

## Run it

The app runs against a Supabase project and the configured AI providers. There is no local database or fake-provider mode.

### Prerequisites

- Node.js 20.11 or later and npm
- A Supabase project with its database, Auth, and Storage available
- API keys for [Jina](https://jina.ai/api-dashboard/key-manager), [Gemini](https://aistudio.google.com/app/apikey), and [LlamaCloud](https://cloud.llamaindex.ai/)

### Configure

1. Install dependencies:

   ```sh
   npm ci
   ```

2. Copy `.env.example` to `.env` in the repository root. Fill in the Supabase database connection string, project URL, service role key, and the Jina, Gemini, and LlamaCloud API keys. Keep `.env` private; never commit service-role or provider keys.

3. Copy `apps/web/.env.local.example` to `apps/web/.env.local`. Fill in the Supabase project URL and **anon/public** key. Keep the Supabase service-role key out of the frontend environment.

4. Apply the database schema to the Supabase project:

   ```sh
   npm run db:migrate
   ```

   This uses `DATABASE_URL` and `DATABASE_SSL` from the root `.env`. Migrations are tracked and applied once each.

### Start the app

From the repository root, run:

```sh
npm run dev
```

This starts the API and frontend together. Open [http://localhost:3000](http://localhost:3000); the API listens on port 4000 and reports database connectivity at [http://localhost:4000/health](http://localhost:4000/health).

For separate processes, use `npm run dev:api` and `npm run dev:web` in two terminals. To make a production build, run `npm run build`, then configure and start the API and web workspaces with your production process manager.

## How it works

1. Supabase Auth authenticates the user. The frontend sends the user's access token to the Express API.
2. The API validates the token and accesses Postgres in the authenticated role. Row-level security restricts documents and conversations to their owner.
3. PDF uploads go to a private Supabase Storage bucket. A database-backed worker claims queued versions using `FOR UPDATE SKIP LOCKED`.
4. The worker parses each PDF with LlamaParse v2, splits the result into chunks, embeds the chunks with Jina Embeddings v3, and stores them with page references in Postgres/pgvector.
5. Chat embeds the question, combines vector similarity with Postgres full-text search, and asks Gemini for a structured answer from the retrieved chunks. The API validates citation IDs and figures before returning the answer; unsupported or invalid answers abstain.
6. Deletion hides a document immediately and enqueues storage and row cleanup for the background worker.

## Decisions and trade-offs

- **Supabase/Postgres for auth, storage, and data.** This keeps authentication, private file storage, relational data, row-level security, and pgvector in one managed service. It also makes a Supabase project and network access required for normal use.
- **Postgres hybrid retrieval instead of a separate vector database.** Exact vector scans are combined with full-text search using reciprocal-rank fusion. Avoiding an approximate vector index prevents filtered searches from silently dropping relevant chunks, at the cost of slower searches as the corpus grows.
- **Jina Embeddings v3 with 768 dimensions.** This fits the current `vector(768)` schema. Query and passage embeddings use separate retrieval tasks. Switching embedding models requires re-embedding the corpus; vectors from different models are not interchangeable.
- **LlamaParse v2 and Gemini generation.** Parsing and answer generation stay behind provider interfaces. Their quality and availability depend on third-party accounts, quotas, and API changes.
- **Database-backed workers instead of Redis or a queue service.** Postgres leases and retries keep the deployment smaller, but processing capacity is tied to API instances and database availability.
- **Conservative answer validation.** Every generated sentence needs valid source IDs, and figures must appear in cited source text. This reduces unsupported answers but can reject correct paraphrases or miss unsupported non-numeric claims.

## Not built

- **A local/offline stack or fake AI mode.** The repository now targets the real Supabase and provider-backed flow, so development requires configured external services.
- **A separate vector database, Redis, or distributed job queue.** Postgres is sufficient for the current scope; introducing more services would add setup and operations work.
- **Agents, external tools, or web search in chat.** Answers are intended to come from the user's uploaded documents, so the model has no tools to expand its evidence source.
- **General file ingestion beyond PDFs.** The upload and parsing pipeline is scoped to PDFs to keep parsing, page references, and citations consistent.
- **Approximate nearest-neighbor search or a reranker.** The current exact hybrid search favors predictable filtering and simpler validation; larger corpora may require a measured redesign.

## Biggest risks

- **Incorrect answers can still pass validation.** Citation-ID and number checks cannot prove that every non-numeric claim is fully supported. Users should verify important answers against the cited pages.
- **Third-party limits and costs.** Ingestion and chat depend on Jina, LlamaCloud, Gemini, and Supabase quotas, connectivity, and pricing. A quota or service failure can stop processing or cause abstentions.
- **Sensitive document handling.** PDFs and extracted text are sent to configured providers for parsing, embeddings, and generation. Review each provider's retention, privacy, and account settings before uploading confidential files.
- **Scaling limits.** Exact vector scans, in-process workers, and database polling are simple at small scale but may become slow or contend for database capacity as usage grows.
- **Regression risk.** The automated test suites were removed, so changes currently rely more heavily on typechecking, builds, and manual review.

## AI setup and use

- [`CLAUDE.md`](CLAUDE.md) records the coding rules and product constraints used while working with AI coding tools.
- [`apps/api/src/rag/prompt.ts`](apps/api/src/rag/prompt.ts) contains the runtime system prompt and source-handling rules used for answer generation.
- [`docs/AI_MISTAKES.md`](docs/AI_MISTAKES.md) records one concrete AI coding mistake and how it was detected and corrected.

#!/usr/bin/env bash
# One command to run the whole product locally, OFFLINE, with no API keys:
#   local Postgres + pgvector, a Supabase Auth stand-in, the API with local providers
#   (plain-text parsing, lexical embeddings, extractive answers) and the web app.
# For the real stack (Supabase + LlamaParse + Gemini) see README "Running for real".
set -euo pipefail
cd "$(dirname "$0")/.."

bash scripts/start-local-db.sh
PGPASSWORD=postgres psql -h localhost -U postgres -tc "select 1 from pg_database where datname = 'virallens_dev'" | grep -q 1 \
  || PGPASSWORD=postgres psql -h localhost -U postgres -c "create database virallens_dev"

export DATABASE_URL=postgres://postgres:postgres@localhost:5432/virallens_dev
export SUPABASE_JWT_SECRET=local-dev-jwt-secret-must-be-at-least-32-chars
export SUPABASE_URL=http://localhost:54321
export PROVIDERS=fake
export NODE_ENV=development
export CORS_ORIGIN=http://localhost:3000
export NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321
export NEXT_PUBLIC_SUPABASE_ANON_KEY=local-dev-anon-key
export NEXT_PUBLIC_API_URL=http://localhost:4000

npm run build -w packages/shared >/dev/null
(cd apps/api && npx tsx scripts/migrate.ts --local-shim)

npx concurrently -k -n auth,api,web -c magenta,blue,green \
  "cd apps/api && npx tsx scripts/dev-auth.ts" \
  "cd apps/api && npx tsx src/server.ts" \
  "npm run dev -w apps/web"

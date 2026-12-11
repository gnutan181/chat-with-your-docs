#!/usr/bin/env bash
# Starts a local Postgres 16 with pgvector for the automated test suite.
# Uses the system cluster if present (Ubuntu/Debian), otherwise Docker.
set -euo pipefail

if command -v pg_ctlcluster >/dev/null 2>&1 && pg_lsclusters 2>/dev/null | grep -q '^16 *main'; then
  if ! dpkg -s postgresql-16-pgvector >/dev/null 2>&1; then
    echo "Installing pgvector for Postgres 16..."
    sudo apt-get install -y postgresql-16-pgvector
  fi
  pg_ctlcluster 16 main start 2>/dev/null || true
  su postgres -c "psql -qc \"alter user postgres password 'postgres'\"" 2>/dev/null \
    || sudo -u postgres psql -qc "alter user postgres password 'postgres'"
  echo "Local Postgres 16 ready on :5432"
elif command -v docker >/dev/null 2>&1; then
  if ! docker ps --format '{{.Names}}' | grep -q '^virallens-test-db$'; then
    docker run -d --rm --name virallens-test-db -e POSTGRES_PASSWORD=postgres -p 5432:5432 pgvector/pgvector:pg16
  fi
  echo "Waiting for Postgres..."
  until docker exec virallens-test-db pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
  echo "Dockerised Postgres 16 + pgvector ready on :5432"
else
  echo "Need either a local Postgres 16 cluster or Docker." >&2
  exit 1
fi

-- ViralLens: Chat With Your Documents. Core schema.
--
-- Design principles (see README "Data model"):
--   * All app tables live in schema `app`, which is NOT exposed through Supabase's
--     PostgREST API. Clients can only reach data through our Express API.
--   * Defense in depth: every table carries owner_id, has RLS ENABLED + FORCED with
--     owner_id = auth.uid(), and child rows use composite foreign keys so owner_id
--     can never disagree with the parent row.
--   * Document versions are immutable once ready. Retrieval only ever reads the
--     version pointed to by documents.active_version_id, which is switched atomically.

create extension if not exists vector with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists app;
revoke all on schema app from public;
revoke all on schema app from anon;
grant usage on schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table app.documents (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references auth.users (id) on delete cascade,
  title             text not null check (char_length(title) between 1 and 300),
  active_version_id uuid,
  deleted_at        timestamptz,
  created_at        timestamptz not null default now(),
  unique (id, owner_id)
);
create index documents_owner_idx on app.documents (owner_id, created_at desc);

create table app.document_versions (
  id                uuid primary key default gen_random_uuid(),
  document_id       uuid not null,
  owner_id          uuid not null,
  version_no        integer not null check (version_no > 0),
  storage_path      text not null,
  original_filename text not null check (char_length(original_filename) between 1 and 500),
  byte_size         bigint not null check (byte_size > 0),
  sha256            text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  status            text not null default 'queued'
                    check (status in ('queued', 'processing', 'ready', 'failed')),
  page_count        integer,
  injection_flags   text[] not null default '{}',
  error             text,
  attempts          integer not null default 0,
  locked_until      timestamptz,
  next_attempt_at   timestamptz not null default now(),
  ready_at          timestamptz,
  created_at        timestamptz not null default now(),
  unique (document_id, version_no),
  unique (id, owner_id),
  unique (id, document_id),
  foreign key (document_id, owner_id) references app.documents (id, owner_id) on delete cascade
);
create index document_versions_queue_idx on app.document_versions (status, next_attempt_at);

-- The active pointer must reference a version OF THIS SAME document.
alter table app.documents
  add constraint documents_active_version_fk
  foreign key (active_version_id, id)
  references app.document_versions (id, document_id)
  on delete set null (active_version_id);

create table app.chunks (
  id           uuid primary key default gen_random_uuid(),
  version_id   uuid not null,
  document_id  uuid not null,
  owner_id     uuid not null,
  chunk_index  integer not null,
  page_start   integer not null check (page_start >= 1),
  page_end     integer not null,
  section_path text,
  kind         text not null check (kind in ('text', 'table')),
  content      text not null check (char_length(content) > 0),
  tsv          tsvector generated always as (
                 to_tsvector('english', coalesce(section_path, '') || ' ' || content)
               ) stored,
  embedding    extensions.vector(768) not null,
  check (page_end >= page_start),
  unique (version_id, chunk_index),
  foreign key (version_id, owner_id) references app.document_versions (id, owner_id) on delete cascade,
  foreign key (version_id, document_id) references app.document_versions (id, document_id) on delete cascade
);
create index chunks_version_idx on app.chunks (version_id);
create index chunks_owner_idx on app.chunks (owner_id);
create index chunks_tsv_idx on app.chunks using gin (tsv);
-- Vector search is an exact (brute-force) scan over the caller's active chunks, by design:
-- an approximate HNSW index post-filters by owner and can silently drop relevant results.
-- See README "Trade-offs".

create table app.conversations (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users (id) on delete cascade,
  title      text not null default 'New conversation' check (char_length(title) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (id, owner_id)
);
create index conversations_owner_idx on app.conversations (owner_id, created_at desc);

create table app.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  owner_id        uuid not null,
  role            text not null check (role in ('user', 'assistant')),
  content         text not null,
  sentences       jsonb not null default '[]'::jsonb,
  citations       jsonb not null default '[]'::jsonb,
  abstained       boolean not null default false,
  abstain_reason  text,
  redacted        boolean not null default false,
  created_at      timestamptz not null default now(),
  foreign key (conversation_id, owner_id) references app.conversations (id, owner_id) on delete cascade
);
create index messages_conversation_idx on app.messages (conversation_id, created_at);
create index messages_citations_idx on app.messages using gin (citations jsonb_path_ops);

create table app.deletion_jobs (
  id              uuid primary key default gen_random_uuid(),
  document_id     uuid not null,          -- no FK: the document row is removed by this job
  owner_id        uuid not null references auth.users (id) on delete cascade,
  storage_paths   text[] not null default '{}',
  status          text not null default 'pending'
                  check (status in ('pending', 'running', 'done', 'failed')),
  attempts        integer not null default 0,
  last_error      text,
  locked_until    timestamptz,
  next_attempt_at timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  completed_at    timestamptz,
  unique (document_id)
);
create index deletion_jobs_queue_idx on app.deletion_jobs (status, next_attempt_at);

-- ---------------------------------------------------------------------------
-- Integrity triggers
-- ---------------------------------------------------------------------------

-- Assign version_no = max + 1 under a row lock on the parent document, and refuse new
-- versions for documents that are being deleted. SECURITY DEFINER so it sees the real
-- document state; ownership is still enforced by the RLS WITH CHECK and the composite FK.
create or replace function app.tg_versions_before_insert() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  d app.documents%rowtype;
begin
  select * into d from app.documents where id = new.document_id for update;
  if not found then
    raise exception 'document % not found', new.document_id using errcode = 'foreign_key_violation';
  end if;
  if d.deleted_at is not null then
    raise exception 'document % is being deleted', new.document_id using errcode = 'check_violation';
  end if;
  select coalesce(max(version_no), 0) + 1 into new.version_no
    from app.document_versions where document_id = new.document_id;
  return new;
end $$;

create trigger versions_before_insert
  before insert on app.document_versions
  for each row execute function app.tg_versions_before_insert();

-- A version is immutable in its identity fields always, and entirely once ready.
create or replace function app.tg_versions_immutable() returns trigger
language plpgsql set search_path = app, pg_temp as $$
begin
  if old.status = 'ready' then
    raise exception 'document version % is immutable once ready', old.id using errcode = 'check_violation';
  end if;
  if new.document_id is distinct from old.document_id
     or new.owner_id is distinct from old.owner_id
     or new.version_no is distinct from old.version_no
     or new.storage_path is distinct from old.storage_path
     or new.sha256 is distinct from old.sha256
     or new.byte_size is distinct from old.byte_size
     or new.original_filename is distinct from old.original_filename then
    raise exception 'identity fields of document version % cannot change', old.id using errcode = 'check_violation';
  end if;
  if not (
       (old.status = new.status)
    or (old.status = 'queued' and new.status = 'processing')
    or (old.status = 'processing' and new.status in ('ready', 'failed', 'queued'))
    or (old.status = 'failed' and new.status = 'queued')
  ) then
    raise exception 'invalid version status transition % -> %', old.status, new.status using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger versions_immutable
  before update on app.document_versions
  for each row execute function app.tg_versions_immutable();

-- Chunks can only be written while their version is processing, and never updated.
create or replace function app.tg_chunks_guard() returns trigger
language plpgsql set search_path = app, pg_temp as $$
declare
  st text;
begin
  if tg_op = 'UPDATE' then
    raise exception 'chunks are immutable' using errcode = 'check_violation';
  end if;
  select status into st from app.document_versions where id = new.version_id;
  if st is distinct from 'processing' then
    raise exception 'cannot add chunks to version % in status %', new.version_id, st using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger chunks_guard
  before insert or update on app.chunks
  for each row execute function app.tg_chunks_guard();

-- Soft-deleting a document atomically enqueues its purge job (and snapshots the storage
-- objects to remove, so a retry still knows what to delete after rows are gone).
create or replace function app.tg_documents_enqueue_deletion() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if old.deleted_at is null and new.deleted_at is not null then
    insert into app.deletion_jobs (document_id, owner_id, storage_paths)
    select new.id, new.owner_id, coalesce(array_agg(v.storage_path), '{}')
      from app.document_versions v where v.document_id = new.id
    on conflict (document_id) do nothing;
  end if;
  return new;
end $$;

create trigger documents_enqueue_deletion
  after update of deleted_at on app.documents
  for each row execute function app.tg_documents_enqueue_deletion();

-- ---------------------------------------------------------------------------
-- Atomic version activation (called by the ingestion worker only)
-- ---------------------------------------------------------------------------
-- Returns true if the version became active, false if a NEWER version is already active
-- (two uploads finishing out of order must never roll the document back).
create or replace function app.activate_version(p_version_id uuid) returns boolean
language plpgsql set search_path = app, pg_temp as $$
declare
  v app.document_versions%rowtype;
  d app.documents%rowtype;
  current_no integer;
begin
  select * into v from app.document_versions where id = p_version_id;
  if not found then
    raise exception 'version % not found', p_version_id using errcode = 'no_data_found';
  end if;

  select * into d from app.documents where id = v.document_id for update;
  if d.owner_id is distinct from v.owner_id then
    raise exception 'owner mismatch for version %', p_version_id using errcode = 'check_violation';
  end if;
  if d.deleted_at is not null then
    raise exception 'document % is being deleted', d.id using errcode = 'check_violation';
  end if;
  if v.status <> 'ready' then
    raise exception 'version % is not ready (status %)', p_version_id, v.status using errcode = 'check_violation';
  end if;

  if d.active_version_id is not null then
    select version_no into current_no from app.document_versions where id = d.active_version_id;
    if current_no >= v.version_no then
      return false;
    end if;
  end if;

  update app.documents set active_version_id = v.id where id = d.id;
  return true;
end $$;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table app.documents         enable row level security;
alter table app.documents         force row level security;
alter table app.document_versions enable row level security;
alter table app.document_versions force row level security;
alter table app.chunks            enable row level security;
alter table app.chunks            force row level security;
alter table app.conversations     enable row level security;
alter table app.conversations     force row level security;
alter table app.messages          enable row level security;
alter table app.messages          force row level security;
alter table app.deletion_jobs     enable row level security;
alter table app.deletion_jobs     force row level security;

create policy documents_select on app.documents for select to authenticated
  using (owner_id = auth.uid());
create policy documents_insert on app.documents for insert to authenticated
  with check (owner_id = auth.uid() and active_version_id is null and deleted_at is null);
-- Once a document is marked deleted it can no longer be updated (no "undelete").
create policy documents_update on app.documents for update to authenticated
  using (owner_id = auth.uid() and deleted_at is null)
  with check (owner_id = auth.uid());

create policy versions_select on app.document_versions for select to authenticated
  using (owner_id = auth.uid());
create policy versions_insert on app.document_versions for insert to authenticated
  with check (owner_id = auth.uid() and status = 'queued' and attempts = 0);

create policy chunks_select on app.chunks for select to authenticated
  using (owner_id = auth.uid());

create policy conversations_select on app.conversations for select to authenticated
  using (owner_id = auth.uid());
create policy conversations_insert on app.conversations for insert to authenticated
  with check (owner_id = auth.uid());
create policy conversations_update on app.conversations for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy conversations_delete on app.conversations for delete to authenticated
  using (owner_id = auth.uid());

create policy messages_select on app.messages for select to authenticated
  using (owner_id = auth.uid());
create policy messages_insert on app.messages for insert to authenticated
  with check (owner_id = auth.uid());

create policy deletion_jobs_select on app.deletion_jobs for select to authenticated
  using (owner_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Privileges: least privilege for `authenticated`; workers run as service_role.
-- ---------------------------------------------------------------------------

revoke all on all tables in schema app from public, anon, authenticated;
revoke all on all functions in schema app from public, anon, authenticated;

grant select on all tables in schema app to authenticated;
grant insert on app.documents to authenticated;
grant update (title, deleted_at) on app.documents to authenticated;
grant insert on app.document_versions to authenticated;
grant insert, delete on app.conversations to authenticated;
grant update (title) on app.conversations to authenticated;
grant insert on app.messages to authenticated;

grant all on all tables in schema app to service_role;
grant execute on function app.activate_version(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Storage: private bucket, objects stored under "<owner_id>/...".
-- Uploads/downloads go through the API (service role + signed URLs); this policy
-- additionally confines any direct client read to the caller's own folder.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 26214400, array['application/pdf'])
on conflict (id) do update set public = false;

drop policy if exists "documents bucket: owner read" on storage.objects;
create policy "documents bucket: owner read" on storage.objects for select to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

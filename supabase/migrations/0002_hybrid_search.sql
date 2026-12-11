-- Hybrid retrieval: exact vector similarity + full-text keyword search, fused with
-- Reciprocal Rank Fusion (RRF, k = 60).
--
-- * SECURITY INVOKER: runs with the caller's privileges, so RLS on app.chunks /
--   app.documents restricts results to the caller's own rows.
-- * Only chunks of each document's ACTIVE version are candidates, and soft-deleted
--   documents are excluded, so superseded or deleted content can never be retrieved.
-- * Vector ranking is an exact scan over the caller's active chunks (a MATERIALIZED CTE
--   prevents an approximate index from post-filtering away relevant rows).
-- * Keyword query uses OR semantics over stemmed terms (plainto_tsquery is AND-only, which
--   makes natural-language questions match almost nothing).

create or replace function app.hybrid_search(
  p_query_embedding extensions.vector(768),
  p_query_text      text,
  p_match_count     integer default 8,
  p_document_ids    uuid[] default null,
  p_candidates      integer default 40
)
returns table (
  chunk_id       uuid,
  document_id    uuid,
  version_id     uuid,
  document_title text,
  version_no     integer,
  page_start     integer,
  page_end       integer,
  section_path   text,
  kind           text,
  content        text,
  similarity     double precision,
  keyword_rank   double precision,
  rrf_score      double precision
)
language sql stable security invoker
set search_path = app, extensions, pg_temp
as $$
  with active as materialized (
    select c.id, c.document_id, c.version_id, c.page_start, c.page_end, c.section_path,
           c.kind, c.content, c.tsv, c.embedding, d.title, v.version_no
      from app.chunks c
      join app.documents d
        on d.id = c.document_id
       and d.active_version_id = c.version_id
       and d.deleted_at is null
      join app.document_versions v on v.id = c.version_id
     where p_document_ids is null or c.document_id = any (p_document_ids)
  ),
  q as (
    select nullif(replace(plainto_tsquery('english', coalesce(p_query_text, ''))::text, ' & ', ' | '), '')::tsquery as tsq
  ),
  vec as (
    select a.id,
           1 - (a.embedding <=> p_query_embedding) as similarity,
           row_number() over (order by a.embedding <=> p_query_embedding, a.id) as rnk
      from active a
     order by a.embedding <=> p_query_embedding, a.id
     limit p_candidates
  ),
  kw as (
    select a.id,
           ts_rank_cd(a.tsv, q.tsq, 32) as krank,
           row_number() over (order by ts_rank_cd(a.tsv, q.tsq, 32) desc, a.id) as rnk
      from active a, q
     where q.tsq is not null and a.tsv @@ q.tsq
     order by krank desc, a.id
     limit p_candidates
  ),
  fused as (
    select coalesce(vec.id, kw.id) as id,
           coalesce(1.0 / (60 + vec.rnk), 0) + coalesce(1.0 / (60 + kw.rnk), 0) as rrf,
           vec.similarity,
           kw.krank
      from vec
      full outer join kw on kw.id = vec.id
  )
  select a.id, a.document_id, a.version_id, a.title, a.version_no, a.page_start, a.page_end,
         a.section_path, a.kind, a.content,
         coalesce(f.similarity, 1 - (a.embedding <=> p_query_embedding)),
         coalesce(f.krank, 0),
         f.rrf
    from fused f
    join active a on a.id = f.id
   order by f.rrf desc, a.id
   limit greatest(1, least(p_match_count, 50));
$$;

revoke all on function app.hybrid_search(extensions.vector, text, integer, uuid[], integer) from public, anon;
grant execute on function app.hybrid_search(extensions.vector, text, integer, uuid[], integer) to authenticated, service_role;

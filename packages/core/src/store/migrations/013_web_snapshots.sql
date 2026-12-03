-- Read-only web capture (roadmap A11, D-069): one row per saved snapshot of a page. The readable
-- text is the document (so it's searched, cited and wrapped as untrusted like any source); the
-- page's HTML and a screenshot are blobs, hashed here. A snapshot leaves with its document.
-- Reversible: 013_web_snapshots.down.sql.
create table web_snapshots (
  id text primary key,
  document_id text not null references documents (id) on delete cascade,
  requested_url text not null,
  final_url text not null,
  host text not null,
  title text not null,
  captured_at integer not null,
  text_sha256 text not null,
  html_blob text not null,
  shot_blob text not null,
  words integer not null,
  browser text not null,
  sign_in_wall integer not null default 0,
  blocked_requests integer not null default 0,
  steps text not null default '[]',
  job_id text
);
create index web_snapshots_document on web_snapshots (document_id, captured_at);
create index web_snapshots_host on web_snapshots (host, captured_at);
create index web_snapshots_captured on web_snapshots (captured_at);

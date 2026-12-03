-- MCP trust gateway (roadmap D1, D-073): agents that may propose actions into the approval queue.
-- Only the SHA-256 of an agent's token is stored; the token is shown once, at creation. Scopes
-- name the connectors and action classes an agent may propose for. Revoking keeps the row so
-- receipts and the audit log still name it. Reversible: 014_mcp_agents.down.sql.
create table mcp_agents (
  id text primary key,
  name text not null,
  token_hash text not null unique,
  connectors text not null default '[]',
  action_classes text not null default '[]',
  created_at integer not null,
  last_used_at integer,
  revoked_at integer
);

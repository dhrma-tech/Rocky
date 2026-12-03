-- Commitment corrections (roadmap I5, D-074): what the user said about an extracted commitment.
-- "Not a commitment" removes the item and keeps a snapshot here (so Undo can restore it); editing
-- an extracted item's owner, due date or wording records which field was wrong. These rows are
-- the user's private eval set (`rocky commitments corrections`). They leave with their document.
-- Reversible: 015_commitment_feedback.down.sql.
create table commitment_feedback (
  id text primary key,
  document_id text not null references documents (id) on delete cascade,
  commitment_id text not null,
  verdict text not null check (verdict in ('not_a_commitment', 'wrong_owner', 'wrong_deadline', 'wrong_text')),
  extracted_text text not null,
  evidence_quote text not null,
  -- not_a_commitment: the removed row as JSON; otherwise the corrected value as JSON.
  detail text not null default '{}',
  created_at integer not null
);
create index commitment_feedback_document on commitment_feedback (document_id);
create index commitment_feedback_created on commitment_feedback (created_at);

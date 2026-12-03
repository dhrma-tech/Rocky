import type { CommitmentPatch } from "@rocky/contracts";
import { ulid } from "ulid";
import { appendAudit } from "../audit/append.ts";
import type { Db } from "../store/db.ts";

/**
 * Corrections to extracted commitments (roadmap I5, D-074). Wrong "you owe" items cost more trust
 * than missing ones, so one click removes a false commitment, and every correction is kept as a
 * labelled case: the user's own, private eval set. Only extracted items count (confidence is set);
 * commitments the user typed in are theirs to change freely.
 */

export type CommitmentVerdict =
  | "not_a_commitment"
  | "wrong_owner"
  | "wrong_deadline"
  | "wrong_text";

interface Row {
  id: string;
  text: string;
  owner_entity_id: string | null;
  counterparty_entity_id: string | null;
  deadline: number | null;
  deadline_text: string | null;
  status: string;
  source_document_id: string;
  anchor: string;
  evidence_quote: string;
  confidence: number | null;
  user_edited: number;
  created_at: number;
  updated_at: number;
}

export class FeedbackError extends Error {
  readonly code = "NOT_FOUND";
}

const rowOf = (db: Db, id: string): Row | undefined =>
  db.prepare("select * from commitments where id = ?").get(id) as Row | undefined;

function insert(db: Db, r: Row, verdict: CommitmentVerdict, detail: unknown, now: number): string {
  const id = ulid(now);
  db.prepare(
    `insert into commitment_feedback (id, document_id, commitment_id, verdict, extracted_text, evidence_quote, detail, created_at)
     values (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    r.source_document_id,
    r.id,
    verdict,
    r.text,
    r.evidence_quote,
    JSON.stringify(detail),
    now,
  );
  return id;
}

/**
 * Records which fields of an extracted commitment the user corrected. Call before applying the
 * patch. Status changes (done, dropped) are not corrections.
 */
export function recordCorrections(
  db: Db,
  id: string,
  patch: CommitmentPatch,
  now = Date.now(),
): number {
  const r = rowOf(db, id);
  if (!r || r.confidence === null) return 0;
  let n = 0;
  if (patch.ownerEntityId !== undefined && patch.ownerEntityId !== r.owner_entity_id) {
    insert(db, r, "wrong_owner", { from: r.owner_entity_id, to: patch.ownerEntityId }, now);
    n++;
  }
  if (patch.deadline !== undefined && patch.deadline !== r.deadline) {
    insert(db, r, "wrong_deadline", { from: r.deadline, to: patch.deadline }, now);
    n++;
  }
  if (patch.text !== undefined && patch.text !== r.text) {
    insert(db, r, "wrong_text", { to: patch.text }, now);
    n++;
  }
  return n;
}

/** "Not a commitment": removes the item, keeps it as a labelled case. Returns the id for Undo. */
export function rejectCommitment(db: Db, id: string, now = Date.now()): { feedbackId: string } {
  return db.transaction(() => {
    const r = rowOf(db, id);
    if (!r) throw new FeedbackError("commitment not found");
    const feedbackId = insert(db, r, "not_a_commitment", r, now);
    db.prepare("delete from commitments where id = ?").run(id);
    appendAudit(db, {
      eventType: "commitment_rejected",
      actor: "user",
      subjectType: "commitment",
      subjectId: id,
      meta: { feedbackId },
      at: now,
    });
    return { feedbackId };
  })();
}

/** Undo for "Not a commitment": puts the row back and forgets the case. */
export function undoRejectCommitment(db: Db, feedbackId: string, now = Date.now()): { id: string } {
  return db.transaction(() => {
    const f = db
      .prepare(
        "select detail from commitment_feedback where id = ? and verdict = 'not_a_commitment'",
      )
      .get(feedbackId) as { detail: string } | undefined;
    if (!f) throw new FeedbackError("nothing to undo");
    const r = JSON.parse(f.detail) as Row;
    if (!db.prepare("select 1 from documents where id = ?").get(r.source_document_id))
      throw new FeedbackError("its source was deleted");
    db.prepare(
      `insert into commitments (id, text, owner_entity_id, counterparty_entity_id, deadline, deadline_text, status,
         source_document_id, anchor, evidence_quote, confidence, user_edited, created_at, updated_at)
       values (@id, @text, @owner_entity_id, @counterparty_entity_id, @deadline, @deadline_text, @status,
         @source_document_id, @anchor, @evidence_quote, @confidence, @user_edited, @created_at, @updated_at)`,
    ).run(r);
    db.prepare("delete from commitment_feedback where id = ?").run(feedbackId);
    appendAudit(db, {
      eventType: "commitment_restored",
      actor: "user",
      subjectType: "commitment",
      subjectId: r.id,
      at: now,
    });
    return { id: r.id };
  })();
}

export interface CommitmentCase {
  verdict: CommitmentVerdict;
  documentTitle: string;
  extractedText: string;
  evidenceQuote: string;
  correction: unknown;
  at: number;
}

/** Every correction as a labelled case, newest first: the user's private eval set. */
export function commitmentCorrections(db: Db): CommitmentCase[] {
  return (
    db
      .prepare(
        `select f.verdict, d.title, f.extracted_text, f.evidence_quote, f.detail, f.created_at
         from commitment_feedback f join documents d on d.id = f.document_id
         order by f.created_at desc`,
      )
      .all() as {
      verdict: CommitmentVerdict;
      title: string;
      extracted_text: string;
      evidence_quote: string;
      detail: string;
      created_at: number;
    }[]
  ).map((r) => ({
    verdict: r.verdict,
    documentTitle: r.title,
    extractedText: r.extracted_text,
    evidenceQuote: r.evidence_quote,
    correction: r.verdict === "not_a_commitment" ? null : (JSON.parse(r.detail) as unknown),
    at: r.created_at,
  }));
}

/**
 * How extraction did on what the user reviewed: extracted items still standing plus those they
 * removed. Precision here is the share of extracted items not removed as "not a commitment".
 */
export function commitmentAccuracy(db: Db): {
  extracted: number;
  rejected: number;
  corrected: number;
  precision: number | null;
} {
  const standing = (
    db.prepare("select count(*) n from commitments where confidence is not null").get() as {
      n: number;
    }
  ).n;
  const counts = db
    .prepare(
      `select sum(verdict = 'not_a_commitment') rejected,
              count(distinct case when verdict <> 'not_a_commitment' then commitment_id end) corrected
       from commitment_feedback`,
    )
    .get() as { rejected: number | null; corrected: number | null };
  const rejected = counts.rejected ?? 0;
  const extracted = standing + rejected;
  return {
    extracted,
    rejected,
    corrected: counts.corrected ?? 0,
    precision: extracted ? (extracted - rejected) / extracted : null,
  };
}

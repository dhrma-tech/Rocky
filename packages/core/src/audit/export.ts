import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ActionRecord, AuditVerify } from "@rocky/contracts";
import { z } from "zod";
import { sha256 } from "../store/blobs.ts";
import type { Db } from "../store/db.ts";
import { type AuditRowHashInput, appendAudit, GENESIS_HASH, rowHash } from "./append.ts";
import { verifyAuditChain } from "./verify.ts";

/**
 * Receipts for agent actions (roadmap D2, D-072): export the hash chain so anyone can check it
 * without Rocky, an evidence pack per action, and an optional anchor of the chain head in a git
 * repository the user owns. Exports carry IDs, hashes and metadata; payload bodies only when asked.
 */

export const AUDIT_EXPORT_FORMAT = "rocky-audit/1";
export const EVIDENCE_FORMAT = "rocky-evidence/1";

const RowSchema = z.object({
  seq: z.number().int().positive(),
  at: z.number().int(),
  eventType: z.string(),
  actor: z.string(),
  subjectType: z.string().nullable(),
  subjectId: z.string().nullable(),
  payloadHash: z.string().nullable(),
  /** Canonical JSON exactly as hashed. */
  meta: z.string(),
  prevHash: z.string(),
  rowHash: z.string(),
});
export type AuditExportRow = z.infer<typeof RowSchema>;

export const AuditExportSchema = z.object({
  format: z.literal(AUDIT_EXPORT_FORMAT),
  exportedAt: z.number().int(),
  /** The chain head when exported; compare it with an anchor. */
  head: z.object({ seq: z.number().int(), rowHash: z.string() }).nullable(),
  rows: z.array(RowSchema),
  /** Payload bodies by hash (canonical JSON), only with includePayloads. Purged ones are absent. */
  payloads: z.record(z.string(), z.string()).optional(),
});
export type AuditExport = z.infer<typeof AuditExportSchema>;

interface DbRow {
  seq: number;
  at: number;
  event_type: string;
  actor: string;
  subject_type: string | null;
  subject_id: string | null;
  payload_hash: string | null;
  meta: string;
  prev_hash: string;
  row_hash: string;
}

const toRow = (r: DbRow): AuditExportRow => ({
  seq: r.seq,
  at: r.at,
  eventType: r.event_type,
  actor: r.actor,
  subjectType: r.subject_type,
  subjectId: r.subject_id,
  payloadHash: r.payload_hash,
  meta: r.meta,
  prevHash: r.prev_hash,
  rowHash: r.row_hash,
});

const toHashInput = (r: AuditExportRow): AuditRowHashInput => ({
  prev_hash: r.prevHash,
  at: r.at,
  event_type: r.eventType,
  actor: r.actor,
  subject_type: r.subjectType,
  subject_id: r.subjectId,
  payload_hash: r.payloadHash,
  meta: r.meta,
});

export function auditHead(db: Db): { seq: number; rowHash: string } | null {
  const r = db.prepare("select seq, row_hash from audit_log order by seq desc limit 1").get() as
    | { seq: number; row_hash: string }
    | undefined;
  return r ? { seq: r.seq, rowHash: r.row_hash } : null;
}

/** A contiguous slice of the chain (all of it by default), ready to write as JSON. */
export function exportAudit(
  db: Db,
  opts: { fromSeq?: number; toSeq?: number; includePayloads?: boolean; now?: number } = {},
): AuditExport {
  const rows = (
    db
      .prepare("select * from audit_log where seq >= ? and seq <= ? order by seq")
      .all(opts.fromSeq ?? 1, opts.toSeq ?? Number.MAX_SAFE_INTEGER) as DbRow[]
  ).map(toRow);
  let payloads: Record<string, string> | undefined;
  if (opts.includePayloads) {
    payloads = {};
    const get = db.prepare("select body from audit_payloads where payload_hash = ?");
    for (const r of rows) {
      if (!r.payloadHash || payloads[r.payloadHash]) continue;
      const p = get.get(r.payloadHash) as { body: string } | undefined;
      if (p) payloads[r.payloadHash] = p.body;
    }
  }
  return {
    format: AUDIT_EXPORT_FORMAT,
    exportedAt: opts.now ?? Date.now(),
    head: auditHead(db),
    rows,
    ...(payloads ? { payloads } : {}),
  };
}

/**
 * Checks an export with no database: each row's hash recomputes, each links to the one before,
 * the first links to the genesis hash when the export starts at seq 1, and any included payload
 * body hashes to its row's payload hash.
 */
export function verifyAuditExport(input: unknown): AuditVerify & { head?: string } {
  const parsed = AuditExportSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, checked: 0, reason: `not a ${AUDIT_EXPORT_FORMAT} file` };
  const { rows, payloads } = parsed.data;
  let prev: string | null = rows[0]?.seq === 1 ? GENESIS_HASH : (rows[0]?.prevHash ?? null);
  let checked = 0;
  for (const [i, r] of rows.entries()) {
    if (i > 0 && r.seq !== (rows[i - 1] as AuditExportRow).seq + 1)
      return { ok: false, checked, firstBrokenSeq: r.seq, reason: "a row is missing before this" };
    if (r.prevHash !== prev)
      return {
        ok: false,
        checked,
        firstBrokenSeq: r.seq,
        reason: "prev_hash does not link to the previous row",
      };
    if (rowHash(toHashInput(r)) !== r.rowHash)
      return {
        ok: false,
        checked,
        firstBrokenSeq: r.seq,
        reason: "row contents do not match row_hash",
      };
    const body = r.payloadHash ? payloads?.[r.payloadHash] : undefined;
    if (body !== undefined && sha256(body) !== r.payloadHash)
      return {
        ok: false,
        checked,
        firstBrokenSeq: r.seq,
        reason: "payload body does not match payload_hash",
      };
    prev = r.rowHash;
    checked++;
  }
  return { ok: true, checked, ...(prev && rows.length ? { head: prev } : {}) };
}

// --- Evidence pack per action ---

export interface EvidencePack {
  format: typeof EVIDENCE_FORMAT;
  generatedAt: number;
  action: {
    id: string;
    type: string;
    title: string;
    connectorId: string | null;
    risk: string;
    actionClass: string;
    review: string;
    status: string;
    origin: string;
    createdAt: number;
  };
  /** What was (or would be) sent, and its hash. */
  payload: unknown;
  payloadHash: string;
  approval: {
    approvedAt: number | null;
    approvedBy: ActionRecord["approvedBy"];
    /** The hash the approval was bound to equals the payload's hash. */
    boundToPayload: boolean | null;
  };
  sources: { citations: ActionRecord["citations"]; provenance: ActionRecord["provenance"] };
  result: unknown;
  error: string | null;
  /** Every audit row about this action, with its chain hashes. */
  timeline: AuditExportRow[];
  chain: { verify: AuditVerify; head: { seq: number; rowHash: string } | null };
}

export function evidencePack(db: Db, action: ActionRecord, now = Date.now()): EvidencePack {
  const timeline = (
    db
      .prepare(
        "select * from audit_log where subject_type = 'action' and subject_id = ? order by seq",
      )
      .all(action.id) as DbRow[]
  ).map(toRow);
  const approved = db
    .prepare("select approved_hash from actions_queue where id = ?")
    .get(action.id) as { approved_hash: string | null } | undefined;
  return {
    format: EVIDENCE_FORMAT,
    generatedAt: now,
    action: {
      id: action.id,
      type: action.type,
      title: action.title,
      connectorId: action.connectorId,
      risk: action.risk,
      actionClass: action.actionClass,
      review: action.review,
      status: action.status,
      origin: action.origin,
      createdAt: action.createdAt,
    },
    payload: action.payload,
    payloadHash: action.payloadHash,
    approval: {
      approvedAt: action.approvedAt,
      approvedBy: action.approvedBy,
      boundToPayload: approved?.approved_hash
        ? approved.approved_hash === action.payloadHash
        : null,
    },
    sources: { citations: action.citations, provenance: action.provenance },
    result: action.result,
    error: action.error,
    timeline,
    chain: { verify: verifyAuditChain(db), head: auditHead(db) },
  };
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
const when = (ms: number | null) => (ms === null ? "—" : new Date(ms).toISOString());

/**
 * A printable page for the pack (save as PDF from the browser). Self-contained, no script, no
 * remote anything; every value is escaped because payloads and sources are untrusted text.
 */
export function evidencePackHtml(p: EvidencePack): string {
  const row = (k: string, v: string) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`;
  const by =
    p.approval.approvedBy === null
      ? "not approved"
      : p.approval.approvedBy.kind === "rule"
        ? `rule ${esc(p.approval.approvedBy.ruleId)}`
        : "you";
  const sources = p.sources.provenance.length
    ? p.sources.provenance.map((s) => `<li>${esc(JSON.stringify(s))}</li>`).join("")
    : "<li>No sources cited.</li>";
  const timeline = p.timeline
    .map(
      (r) =>
        `<tr><td>${r.seq}</td><td>${esc(when(r.at))}</td><td>${esc(r.eventType)}</td><td>${esc(r.actor)}</td><td><code>${esc(r.rowHash)}</code></td></tr>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Evidence: ${esc(p.action.title)}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:1.6rem}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:.3rem .5rem;text-align:left;vertical-align:top}
th{width:28%;background:#f4f4f4}code,pre{font:12px/1.4 ui-monospace,monospace;overflow-wrap:anywhere;white-space:pre-wrap}
.ok{color:#1d6b35}.bad{color:#a11}
</style></head><body>
<h1>Evidence for: ${esc(p.action.title)}</h1>
<p>Generated ${esc(when(p.generatedAt))} by Rocky (${EVIDENCE_FORMAT}). Payloads and sources below are untrusted text, shown as written.</p>
<h2>Action</h2><table>
${row("ID", `<code>${esc(p.action.id)}</code>`)}
${row("Type", esc(p.action.type))}
${row("Destination", esc(p.action.connectorId ?? "—"))}
${row("Risk / class / review", esc(`${p.action.risk} / ${p.action.actionClass} / ${p.action.review}`))}
${row("Status", esc(p.action.status))}
${row("Proposed", `${esc(when(p.action.createdAt))} from ${esc(p.action.origin)}`)}
</table>
<h2>Approval</h2><table>
${row("Approved", `${esc(when(p.approval.approvedAt))} by ${by}`)}
${row(
  "Bound to this payload",
  p.approval.boundToPayload === null
    ? "—"
    : p.approval.boundToPayload
      ? '<span class="ok">yes: the approved hash equals the payload hash</span>'
      : '<span class="bad">NO: the approved hash differs from the payload hash</span>',
)}
${row("Payload SHA-256", `<code>${esc(p.payloadHash)}</code>`)}
</table>
<h2>Payload</h2><pre>${esc(JSON.stringify(p.payload, null, 2))}</pre>
<h2>Sources</h2><ul>${sources}</ul>
<h2>Result</h2><pre>${esc(p.error ? `Failed: ${p.error}` : JSON.stringify(p.result ?? null, null, 2))}</pre>
<h2>Audit trail</h2>
<table><tr><th>Seq</th><th>Time</th><th>Event</th><th>Actor</th><th>Row hash</th></tr>${timeline}</table>
<p>Audit chain: ${
    p.chain.verify.ok
      ? `<span class="ok">intact, ${p.chain.verify.checked} entries verified</span>`
      : `<span class="bad">BROKEN at entry ${p.chain.verify.firstBrokenSeq ?? "?"}: ${esc(p.chain.verify.reason ?? "")}</span>`
  }. Head: ${p.chain.head ? `#${p.chain.head.seq} <code>${esc(p.chain.head.rowHash)}</code>` : "—"}.</p>
</body></html>`;
}

// --- Anchoring the head in a git repository ---

export const ANCHOR_FILE = "rocky-audit-anchors.txt";

export class AnchorError extends Error {
  readonly code = "BAD_REQUEST";
}

/**
 * Appends the chain head to `rocky-audit-anchors.txt` in a git repository the user chose and
 * commits it there. Rocky never pushes: publishing the commit (to a public repository, so the
 * head is witnessed off this machine) is the user's step. Audited as `audit_anchored`.
 */
export function anchorAuditHead(
  db: Db,
  repoDir: string,
  opts: { now?: number; git?: (args: string[]) => string } = {},
): { seq: number; rowHash: string; commit: string } | null {
  const git =
    opts.git ??
    ((args: string[]) =>
      execFileSync("git", ["-C", repoDir, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim());
  if (!fs.existsSync(path.join(repoDir, ".git")))
    throw new AnchorError(`${repoDir} is not a git repository (git init it first).`);
  const head = auditHead(db);
  if (!head) return null;
  const now = opts.now ?? Date.now();
  fs.appendFileSync(
    path.join(repoDir, ANCHOR_FILE),
    `${new Date(now).toISOString()}\t${head.seq}\t${head.rowHash}\n`,
  );
  git(["add", "--", ANCHOR_FILE]);
  git([
    "commit",
    "--quiet",
    "-m",
    `Rocky audit head #${head.seq} ${head.rowHash}`,
    "--",
    ANCHOR_FILE,
  ]);
  const commit = git(["rev-parse", "HEAD"]);
  appendAudit(db, {
    eventType: "audit_anchored",
    actor: "system",
    meta: { seq: head.seq, rowHash: head.rowHash, commit },
    at: now,
  });
  return { ...head, commit };
}

/** The newest anchor Rocky made, from the audit log. */
export function lastAnchor(db: Db): { at: number; seq: number; commit: string } | null {
  const r = db
    .prepare(
      "select at, meta from audit_log where event_type = 'audit_anchored' order by seq desc limit 1",
    )
    .get() as { at: number; meta: string } | undefined;
  if (!r) return null;
  const m = JSON.parse(r.meta) as { seq: number; commit: string };
  return { at: r.at, seq: m.seq, commit: m.commit };
}

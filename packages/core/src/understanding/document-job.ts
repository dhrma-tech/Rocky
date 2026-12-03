import type { AppConfig, Channel } from "@rocky/contracts";
import { ulid } from "ulid";
import { normAlias, userEntityId } from "../entities/entities.ts";
import { enqueue, type Job, setJobProgress } from "../jobs/queue.ts";
import type { Db } from "../store/db.ts";
import {
  buildWindows,
  extractWindow,
  type MeetingContext,
  parseDeadline,
  type Seg,
  type ValidCommitment,
} from "./extract.ts";
import { isDuplicateCommitment, ownerId, type UnderstandDeps } from "./understand-job.ts";

/**
 * Commitments from mail and chats (roadmap D6, D-075). The meeting pipeline (extract, verbatim
 * evidence check, one repair, dedup) runs over a message document: each email heading or chat
 * line becomes a segment with its sender, and the user's own lines are labelled You. Off by
 * default (`understanding.messages`): every thread costs a local model call.
 */

export const UNDERSTAND_DOC_JOB = "understand_document";
export const MESSAGE_SOURCE_TYPES: ReadonlySet<string> = new Set(["email", "chat"]);

/** "From Dana Lee <dana@x.org> to … on 2026-…" (Gmail units) */
const EMAIL_HEADING = /^(?:#+\s*)?From (.+?) to .* on \d{4}-\d{2}-\d{2}/;
/** "**Dana** (14:02): text" (chat importers) */
const CHAT_LINE = /^\*\*(.+?)\*\* \(([^)]*)\): (.*)$/;

interface SegSource {
  chunkId: string;
  anchor: unknown;
}

/** Queues extraction for a new or changed message document when the user turned it on. */
export function maybeQueueDocumentUnderstanding(
  db: Db,
  config: Pick<AppConfig, "understanding">,
  documentId: string,
): string | null {
  if (!config.understanding.messages) return null;
  const d = db.prepare("select source_type from documents where id = ?").get(documentId) as
    | { source_type: string }
    | undefined;
  if (!d || !MESSAGE_SOURCE_TYPES.has(d.source_type)) return null;
  return enqueue(db, UNDERSTAND_DOC_JOB, { documentId }, { heavy: true, maxAttempts: 2 });
}

function senderName(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, "")
    .replace(/^"|"$/g, "")
    .trim();
}

/** The sender is the user: one of the user entity's aliases, or its email. */
function isUser(db: Db, me: string, sender: string): boolean {
  const email = /<([^>]+)>/.exec(sender)?.[1]?.toLowerCase();
  const name = normAlias(senderName(sender));
  const row = db
    .prepare(
      `select 1 from entity_aliases where entity_id = ? and alias_norm in (?, ?)
       union select 1 from entities where id = ? and lower(primary_email) = ?`,
    )
    .get(me, name, email ? normAlias(email) : "", me, email ?? "");
  return Boolean(row);
}

/** The document's chunks as speaker-labelled segments, in reading order. */
export function messageSegments(
  db: Db,
  documentId: string,
): { segs: Seg[]; sources: Map<string, SegSource> } {
  const me = userEntityId(db);
  const chunks = db
    .prepare("select id, text, anchor from chunks where document_id = ? order by ord")
    .all(documentId) as { id: string; text: string; anchor: string }[];
  const segs: Seg[] = [];
  const sources = new Map<string, SegSource>();
  let speaker = "";
  let n = 0;
  for (const c of chunks) {
    for (const raw of c.text.split(/\n+/)) {
      const line = raw.trim();
      if (!line) continue;
      const h = EMAIL_HEADING.exec(line);
      if (h) {
        speaker = h[1] ?? "";
        continue;
      }
      const chat = CHAT_LINE.exec(line);
      const who = chat ? (chat[1] ?? "") : speaker;
      const text = chat ? (chat[3] ?? "") : line;
      if (!text) continue;
      const mine = who !== "" && isUser(db, me, who);
      const channel: Channel = who === "" ? "mixed" : mine ? "mic" : "system";
      n++;
      const ref = `s${n}`;
      // startMs is the segment's order: the shared pipeline only needs it to sort and anchor.
      segs.push({
        ref,
        startMs: n * 1000,
        endMs: n * 1000 + 999,
        channel,
        speakerLabel: mine ? "You" : senderName(who) || "Someone",
        text,
      });
      sources.set(ref, { chunkId: c.id, anchor: JSON.parse(c.anchor) });
    }
  }
  return { segs, sources };
}

/** The `understand_document` job: extract and store commitments from one message document. */
export async function understandDocument(
  deps: UnderstandDeps,
  job: Job,
): Promise<{ commitments: number; dropped: number } | null> {
  const { db, router } = deps;
  const { documentId } = job.payload as { documentId: string };
  const doc = db
    .prepare("select title, local_only, created_at, updated_at from documents where id = ?")
    .get(documentId) as
    | { title: string; local_only: number; created_at: number | null; updated_at: number | null }
    | undefined;
  if (!doc) return null;
  const { segs, sources } = messageSegments(db, documentId);
  if (!segs.length) return { commitments: 0, dropped: 0 };
  const ctx: MeetingContext = {
    title: doc.title,
    kind: "meeting",
    startedAt: doc.updated_at ?? doc.created_at ?? Date.now(),
  };
  const scope = { localOnly: doc.local_only === 1 };
  const windows = buildWindows(segs);
  const found: ValidCommitment[] = [];
  let dropped = 0;
  const bySeg = new Map(segs.map((s) => [s.startMs, s.ref]));
  for (const [i, win] of windows.entries()) {
    setJobProgress(db, job.id, i / windows.length, `reading part ${i + 1} of ${windows.length}`);
    const r = await extractWindow(router, ctx, win, i, windows.length, scope);
    found.push(...r.commitments);
    dropped += r.dropped;
  }

  return db.transaction(() => {
    const now = Date.now();
    db.prepare("delete from commitments where source_document_id = ? and user_edited = 0").run(
      documentId,
    );
    const existing = db
      .prepare(
        `select owner_entity_id as ownerId, text, deadline from commitments
         where status in ('open', 'waiting') or source_document_id = ?`,
      )
      .all(documentId) as { ownerId: string | null; text: string; deadline: number | null }[];
    const ins = db.prepare(
      `insert into commitments (id, text, owner_entity_id, counterparty_entity_id, deadline, deadline_text, status,
       source_document_id, anchor, evidence_quote, confidence, user_edited, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, 0, ?, ?)`,
    );
    let n = 0;
    for (const c of found) {
      const owner = ownerId(db, c.owner, c.channel);
      const counterparty = ownerId(db, c.counterparty, null);
      const deadline = parseDeadline(c.deadline, ctx.startedAt);
      const row = { ownerId: owner, text: c.text, deadline };
      if (existing.some((e) => isDuplicateCommitment(e, row))) continue;
      existing.push(row);
      const src = sources.get(bySeg.get(c.anchor.startMs) ?? "");
      // The chunk's own anchor (message, text) plus its id, so the source viewer opens that chunk.
      const anchor = { ...(src?.anchor as object), chunkId: src?.chunkId };
      ins.run(
        ulid(now),
        c.text,
        owner,
        counterparty,
        deadline,
        c.deadline,
        documentId,
        JSON.stringify(anchor),
        c.evidenceQuote,
        c.confidence,
        now,
        now,
      );
      n++;
    }
    setJobProgress(db, job.id, 1, "done");
    return { commitments: n, dropped };
  })();
}

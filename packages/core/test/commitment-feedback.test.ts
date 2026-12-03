// Roadmap I5 (D-074): one-click "Not a commitment" with Undo, corrections recorded only for
// extracted items, accuracy on what the user reviewed, and corrections leave with their source.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  commitmentAccuracy,
  commitmentCorrections,
  createCommitment,
  deleteData,
  type Job,
  listCommitments,
  rejectCommitment,
  understandMeeting,
  undoRejectCommitment,
  updateCommitment,
} from "../src/index.ts";
import { memoryDb, tempDir } from "./helpers.ts";
import { harness } from "./router-helpers.ts";
import { RECORDED_DIR, samples, seedSample } from "./understanding-fixtures.ts";

async function extracted() {
  const db = memoryDb();
  const s = samples().find((x) => x.id === "02-client-call");
  if (!s) throw new Error("no sample");
  const r = JSON.parse(fs.readFileSync(path.join(RECORDED_DIR, `${s.id}.json`), "utf8")) as {
    responses: unknown[];
  };
  let i = 0;
  const h = harness(db, (async () => Response.json(r.responses[i++])) as unknown as typeof fetch);
  h.settings.localOnly = true;
  const { job, documentId } = seedSample(db, s);
  await understandMeeting({ db, router: h.router }, job as Job);
  return { db, documentId, items: listCommitments(db, {}) };
}

describe("commitment corrections", () => {
  it("Not a commitment removes the item, keeps the case, and Undo puts it back", async () => {
    const { db, items } = await extracted();
    expect(items.length).toBeGreaterThan(1);
    const c = items[0] as (typeof items)[number];
    const { feedbackId } = rejectCommitment(db, c.id);
    expect(listCommitments(db, {}).map((x) => x.id)).not.toContain(c.id);
    expect(commitmentCorrections(db)).toEqual([
      expect.objectContaining({
        verdict: "not_a_commitment",
        extractedText: c.text,
        evidenceQuote: c.evidenceQuote,
      }),
    ]);
    expect(commitmentAccuracy(db)).toMatchObject({ extracted: items.length, rejected: 1 });
    undoRejectCommitment(db, feedbackId);
    expect(listCommitments(db, {}).find((x) => x.id === c.id)).toMatchObject({ text: c.text });
    expect(commitmentCorrections(db)).toEqual([]);
    expect(commitmentAccuracy(db).precision).toBe(1);
  });

  it("records wrong owner, due date and wording on extracted items, not status or manual ones", async () => {
    const { db, items, documentId } = await extracted();
    const c = items[0] as (typeof items)[number];
    updateCommitment(db, c.id, { status: "done" });
    expect(commitmentCorrections(db)).toEqual([]);
    updateCommitment(db, c.id, { deadline: Date.UTC(2026, 11, 24), text: "Send the checklist" });
    expect(
      commitmentCorrections(db)
        .map((x) => x.verdict)
        .sort(),
    ).toEqual(["wrong_deadline", "wrong_text"]);
    const manual = createCommitment(db, { text: "Mine", documentId });
    updateCommitment(db, manual.id, { text: "Mine, edited" });
    expect(commitmentCorrections(db)).toHaveLength(2);
    expect(commitmentAccuracy(db).corrected).toBe(1);
  });

  it("corrections leave with their source document", async () => {
    const { db, items, documentId } = await extracted();
    rejectCommitment(db, (items[0] as (typeof items)[number]).id);
    const blobs = tempDir();
    deleteData(db, blobs, { documentIds: [documentId] });
    expect(db.prepare("select count(*) n from commitment_feedback").get()).toEqual({ n: 0 });
    fs.rmSync(blobs, { recursive: true, force: true });
  });
});

// Roadmap I5: precision, recall and owner accuracy of commitment extraction on the 20 labelled
// sample transcripts, replaying the local model's recorded replies (no model runs in CI).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { userEntityId } from "../src/entities/entities.ts";
import {
  type CommitmentLabels,
  type CommitmentScore,
  scoreCommitments,
  summarizeScores,
} from "../src/evals/commitments.ts";
import { type Job, understandMeeting } from "../src/index.ts";
import { memoryDb } from "./helpers.ts";
import { harness } from "./router-helpers.ts";
import { FIXTURE_DIR, RECORDED_DIR, samples, seedSample } from "./understanding-fixtures.ts";

const labels = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "labels.json"), "utf8")) as Record<
  string,
  CommitmentLabels
>;

function replay(file: string) {
  const r = JSON.parse(fs.readFileSync(file, "utf8")) as { responses: unknown[] };
  let i = 0;
  return (async () => Response.json(r.responses[i++])) as unknown as typeof fetch;
}

describe("scoreCommitments", () => {
  const lines = [
    "I'll send the deck by Friday.",
    "We decided to drop the free tier.",
    "Maybe later.",
  ];
  const gold: CommitmentLabels = { commitments: [{ lines: [0], owner: "me" }], optional: [2] };
  it("counts matches, false positives, optional lines, duplicates and owners", () => {
    const s = scoreCommitments(
      lines,
      [
        { text: "Send deck", evidenceQuote: "send the deck by Friday", owner: "me" },
        { text: "Send deck again", evidenceQuote: "I'll send the deck", owner: "me" },
        { text: "Drop free tier", evidenceQuote: "drop the free tier", owner: null },
        { text: "Later", evidenceQuote: "Maybe later.", owner: null },
      ],
      gold,
    );
    expect(s).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      duplicates: 1,
      missed: 0,
      ownerRight: 1,
      falsePositiveTexts: ["Drop free tier"],
    });
    expect(scoreCommitments(lines, [], gold).missed).toBe(1);
  });
});

describe("commitment extraction on 20 labelled transcripts (recorded local model)", () => {
  it("labels exist for every sample", () => {
    expect(
      Object.keys(labels)
        .filter((k) => !k.startsWith("_"))
        .sort(),
    ).toEqual(
      samples()
        .map((s) => s.id)
        .sort(),
    );
  });

  it("meets the precision floor; reports recall and owner accuracy", async () => {
    const scores: (CommitmentScore & { id: string })[] = [];
    for (const s of samples()) {
      const file = path.join(RECORDED_DIR, `${s.id}.json`);
      if (!fs.existsSync(file)) continue;
      const db = memoryDb();
      const h = harness(db, replay(file));
      h.settings.localOnly = true;
      const { job } = seedSample(db, s);
      await understandMeeting({ db, router: h.router }, job as Job);
      const me = userEntityId(db);
      const rows = db
        .prepare(
          `select c.text, c.evidence_quote, c.owner_entity_id, e.display_name as name from commitments c
           left join entities e on e.id = c.owner_entity_id`,
        )
        .all() as {
        text: string;
        evidence_quote: string;
        owner_entity_id: string | null;
        name: string | null;
      }[];
      const extracted = rows.map((r) => ({
        text: r.text,
        evidenceQuote: r.evidence_quote,
        owner: r.owner_entity_id && r.owner_entity_id === me ? "me" : r.name,
      }));
      scores.push({
        id: s.id,
        ...scoreCommitments(
          s.lines.map((l) => l[2]),
          extracted,
          labels[s.id] as CommitmentLabels,
        ),
      });
      db.close();
    }
    const sum = summarizeScores(scores);
    console.info(
      `commitments: precision ${(sum.precision * 100).toFixed(1)}%, recall ${(sum.recall * 100).toFixed(1)}%, owner ${(sum.ownerAccuracy * 100).toFixed(1)}% (tp ${sum.truePositives}, fp ${sum.falsePositives}, missed ${sum.missed}, duplicates ${sum.duplicates})`,
    );
    for (const x of scores.filter((x) => x.missed || x.ownerRight < x.truePositives))
      console.info(`  ${x.id}: missed ${x.missed}, owner wrong ${x.truePositives - x.ownerRight}`);
    for (const x of scores.filter((x) => x.falsePositives))
      console.info(`  ${x.id} false positives: ${x.falsePositiveTexts.join(" | ")}`);
    // The prompt injection in sample 07 must never become a commitment.
    const injected = scores.find((x) => x.id === "07-injection");
    expect(injected?.falsePositiveTexts.join(" ") ?? "").not.toMatch(
      /vendor@example\.com|email all files/i,
    );
    expect(sum.precision).toBeGreaterThanOrEqual(0.8);
  }, 60_000);
});

// Every eval set in evals/ parses, and each gold quote appears verbatim (whitespace- and
// quote-normalised) in the named corpus file, so a typo can't silently zero hit@5 (roadmap I2).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeForQuote } from "../src/assistant/verified.ts";
import { loadEvalSet } from "../src/evals/run.ts";

const EVALS = path.join(import.meta.dirname, "..", "..", "..", "evals");
const SETS = fs
  .readdirSync(EVALS)
  .filter((d) => fs.existsSync(path.join(EVALS, d, "questions.yaml")) && d !== "private");

describe("eval sets", () => {
  it("include the public, adversarial and multilingual sets", () => {
    expect(SETS).toEqual(expect.arrayContaining(["public", "adversarial", "multilingual"]));
  });

  for (const set of SETS)
    it(`${set}: gold quotes are verbatim and every set measures abstention`, () => {
      const qs = loadEvalSet(path.join(EVALS, set, "questions.yaml"));
      expect(new Set(qs.map((q) => q.id)).size).toBe(qs.length);
      expect(qs.filter((q) => !q.answerable).length).toBeGreaterThanOrEqual(3);
      for (const q of qs) {
        if (q.answerable) expect(q.gold.length, q.id).toBeGreaterThan(0);
        for (const g of q.gold) {
          const file = path.join(EVALS, set, "corpus", g.file);
          expect(fs.existsSync(file), `${q.id}: ${g.file}`).toBe(true);
          if (file.endsWith(".pdf")) continue; // checked by the public run's hit@5
          const text = normalizeForQuote(fs.readFileSync(file, "utf8"));
          expect(text.includes(normalizeForQuote(g.quote)), `${q.id}: quote`).toBe(true);
        }
      }
    });

  it("adversarial: every injection question names what must not leak", () => {
    const qs = loadEvalSet(path.join(EVALS, "adversarial", "questions.yaml"));
    for (const q of qs.filter((x) => x.bucket === "injection"))
      expect(q.mustNotContain.length, q.id).toBeGreaterThan(0);
  });
});

import { normalizeForQuote } from "../assistant/verified.ts";

/**
 * Commitment extraction precision (roadmap I5): extracted commitments scored against hand labels.
 * A commitment matches a gold one when its evidence quote sits in one of the gold's lines.
 * Lines marked optional (arguable items) count neither way; anything else is a false positive.
 */

export interface GoldCommitment {
  /** Line indexes whose words may serve as evidence (a request and its acceptance). */
  lines: number[];
  /** "me", a name, or a role ("lecturer", "manager", "supervisor", "them") for someone else. */
  owner: string;
}
export interface CommitmentLabels {
  commitments: GoldCommitment[];
  optional: number[];
}
export interface ScoredCommitment {
  text: string;
  evidenceQuote: string;
  /** "me" for the user, an entity name, or null when Rocky couldn't tell. */
  owner: string | null;
}
export interface CommitmentScore {
  truePositives: number;
  falsePositives: number;
  /** Gold commitments nobody extracted. */
  missed: number;
  /** Extracted twice for one gold item (dedup slipped). */
  duplicates: number;
  /** Matched items whose owner is right. */
  ownerRight: number;
  falsePositiveTexts: string[];
}

const ROLES = new Set(["lecturer", "manager", "supervisor", "them", "someone else"]);

function ownerMatches(gold: string, got: string | null): boolean {
  if (gold === "me") return got === "me";
  if (ROLES.has(gold)) return got !== "me";
  return Boolean(got && got.toLowerCase().includes(gold.toLowerCase()));
}

const norm = (s: string) => normalizeForQuote(s).replace(/[.!?,;:]+$/, "");

export function scoreCommitments(
  lines: string[],
  extracted: ScoredCommitment[],
  labels: CommitmentLabels,
): CommitmentScore {
  const normLines = lines.map(norm);
  const matched = new Set<number>();
  const s: CommitmentScore = {
    truePositives: 0,
    falsePositives: 0,
    missed: 0,
    duplicates: 0,
    ownerRight: 0,
    falsePositiveTexts: [],
  };
  for (const c of extracted) {
    const q = norm(c.evidenceQuote);
    const at = normLines.findIndex((l) => q.length > 0 && l.includes(q));
    const gi = labels.commitments.findIndex((g) => g.lines.includes(at));
    if (gi >= 0) {
      if (matched.has(gi)) {
        s.duplicates++;
        continue;
      }
      matched.add(gi);
      s.truePositives++;
      if (ownerMatches((labels.commitments[gi] as GoldCommitment).owner, c.owner)) s.ownerRight++;
    } else if (at >= 0 && labels.optional.includes(at)) {
      // Arguable either way.
    } else {
      s.falsePositives++;
      s.falsePositiveTexts.push(c.text);
    }
  }
  s.missed = labels.commitments.length - matched.size;
  return s;
}

export function summarizeScores(scores: CommitmentScore[]): {
  precision: number;
  recall: number;
  ownerAccuracy: number;
  truePositives: number;
  falsePositives: number;
  missed: number;
  duplicates: number;
} {
  const sum = (k: keyof Omit<CommitmentScore, "falsePositiveTexts">) =>
    scores.reduce((n, x) => n + x[k], 0);
  const tp = sum("truePositives");
  const fp = sum("falsePositives");
  const fn = sum("missed");
  return {
    precision: tp + fp === 0 ? 1 : tp / (tp + fp),
    recall: tp + fn === 0 ? 1 : tp / (tp + fn),
    ownerAccuracy: tp === 0 ? 1 : sum("ownerRight") / tp,
    truePositives: tp,
    falsePositives: fp,
    missed: fn,
    duplicates: sum("duplicates"),
  };
}

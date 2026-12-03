import type { AnswerSentence, Citation, Dropped, DropReason, PathInfo } from "@rocky/contracts";
import { SafeText } from "./SafeText.tsx";
import { CitationChip } from "./trust.tsx";

/**
 * Verified sentences with numbered citation chips (§5.5), shared by Ask, briefs and routines.
 * Partially supported sentences carry a marker; unsupported ones only appear struck through.
 */
export function Sentences({
  answer,
  onOpen,
  className = "font-answer text-base leading-[26px] text-primary",
}: {
  answer: AnswerSentence[];
  onOpen: (c: Citation) => void;
  className?: string;
}) {
  const index = new Map<string, number>();
  const n = (c: Citation) => {
    if (!index.has(c.chunkId)) index.set(c.chunkId, index.size + 1);
    return index.get(c.chunkId) as number;
  };
  return (
    <p className={className}>
      {answer.map((s) => (
        <span
          key={s.i}
          className={s.status === "unsupported" ? "line-through opacity-60" : undefined}
        >
          <SafeText text={s.text} />
          {s.citations.map((c) => (
            <CitationChip key={c.chunkId} index={n(c)} citation={c} onOpen={onOpen} />
          ))}
          {s.status === "partial" && (
            <span className="ml-1 text-xs text-warning" title={s.reason}>
              (partially supported)
            </span>
          )}{" "}
        </span>
      ))}
    </p>
  );
}

/** "Local · model" or "API · model" with the fallback reason (the egress indicator per view). */
export function PathLine({ path }: { path: PathInfo | null }) {
  if (!path) return null;
  return (
    <p className="font-mono text-xs text-tertiary">
      {path.local ? "Local" : "API"} · {path.model}
      {path.fallbackReason && ` (fallback: ${path.fallbackReason.replace(/_/g, " ")})`}
    </p>
  );
}

const WHY: Record<DropReason, [string, string]> = {
  not_supported: ["its source doesn't say it", "their sources don't say them"],
  quote_mismatch: ["its quote isn't in the source", "their quotes aren't in the source"],
  no_citation: ["it cited no passage", "they cited no passage"],
  verifier_unavailable: ["it couldn't be checked", "they couldn't be checked"],
};

/**
 * Roadmap I4: verification is visible. "Rocky left out 2 sentences: 1 because its source doesn't
 * say it, 1 because its quote isn't in the source." Counts only; the dropped text is never shown.
 */
export function DroppedNote({ dropped }: { dropped: Dropped | undefined }) {
  if (!dropped || dropped.count === 0) return null;
  const why = (r: Dropped["byReason"][number]) => WHY[r.reason][r.count === 1 ? 0 : 1];
  const [only] = dropped.byReason;
  const tail =
    dropped.byReason.length === 1 && only
      ? ` because ${why(only)}.`
      : `: ${dropped.byReason.map((r) => `${r.count} because ${why(r)}`).join(", ")}.`;
  const noun = dropped.drafted === 1 ? "sentence" : "sentences";
  return (
    <p className="rk-verify rk-verify--dropped">
      {`Rocky left out ${dropped.count} of ${dropped.drafted} drafted ${noun}${tail}`}
    </p>
  );
}

/**
 * Where an exact quote sits in a text (roadmap I4): whitespace- and quote-mark-tolerant, the
 * occurrence closest to `near`. Null when it isn't there.
 */
export function findQuote(
  text: string,
  quote: string,
  near = 0,
): { start: number; end: number } | null {
  const words = quote
    .normalize("NFKC")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) =>
      w
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/['‘’]/g, "['‘’]")
        .replace(/["“”]/g, '["“”]'),
    );
  if (words.length === 0) return null;
  const re = new RegExp(words.join("\\s+"), "giu");
  let best: { start: number; end: number } | null = null;
  for (const m of text.matchAll(re)) {
    const hit = { start: m.index, end: m.index + m[0].length };
    if (!best || Math.abs(hit.start - near) < Math.abs(best.start - near)) best = hit;
  }
  return best;
}

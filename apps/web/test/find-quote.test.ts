// Roadmap I4: the source viewer highlights the exact quote, not just the chunk around it.
import { describe, expect, it } from "vitest";
import { findQuote } from "../src/components/verified.tsx";

const TEXT =
  "Intro line.\nPriya said: “We decided to drop the free tier” and then,\nlater, we decided to drop the  free\ntier again (a repeat). Cost: $1.40 (per gallon).";

describe("findQuote", () => {
  it("finds a quote across extra whitespace and curly quotes, nearest the chunk", () => {
    const first = findQuote(TEXT, "We decided to drop the free tier");
    expect(first && TEXT.slice(first.start, first.end)).toBe("We decided to drop the free tier");
    const near = findQuote(TEXT, "we decided to drop the free tier", 70);
    expect(near && TEXT.slice(near.start, near.end)).toBe("we decided to drop the  free\ntier");
  });
  it("escapes regex characters and matches Devanagari", () => {
    const m = findQuote(TEXT, "$1.40 (per gallon)");
    expect(m && TEXT.slice(m.start, m.end)).toBe("$1.40 (per gallon)");
    const hi = "नोट: इकाई परीक्षा 12 मार्च को होगी।";
    const h = findQuote(hi, "परीक्षा 12 मार्च");
    expect(h && hi.slice(h.start, h.end)).toBe("परीक्षा 12 मार्च");
  });
  it("returns null when the quote isn't there", () => {
    expect(findQuote(TEXT, "nowhere to be found")).toBeNull();
    expect(findQuote(TEXT, "   ")).toBeNull();
  });
});

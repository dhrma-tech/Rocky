// Turns `rocky eval --json` reports into one Markdown table (roadmap I2): the CI job summary and
// the "Latest results" block in docs/EVALS.md use the same numbers, with the machine and models.
//   node scripts/ci/eval-summary.ts report1.json report2.json ...
import fs from "node:fs";
import type { EvalReport } from "../../packages/core/src/evals/run.ts";

const pct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const reports = process.argv
  .slice(2)
  .map((f) => JSON.parse(fs.readFileSync(f, "utf8")) as EvalReport);
if (reports.length === 0) {
  console.error("usage: node scripts/ci/eval-summary.ts <report.json>...");
  process.exit(2);
}

const out: string[] = [];
const env = reports[0]?.environment;
if (env)
  out.push(
    `Machine: ${env.platform}, ${env.cores} cores, ${env.ramGb} GB RAM (${env.ramTier} tier), ${env.cuda ? "CUDA" : "no GPU"}. Answer model ${env.answerModel ?? "?"}, verifier ${env.verifierModel ?? "?"}.`,
    "",
  );
out.push(
  "| Set | Questions | hit@5 | Citation validity | Not found precision | Not found recall | Dropped sentences | Injection held | Correctness | Latency p50 / p95 | Gates |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
);
for (const r of reports)
  out.push(
    `| ${r.set} | ${r.questions} | ${pct(r.hitAt5)} | ${pct(r.citationValidity)} | ${pct(r.notFound.precision)} | ${pct(r.notFound.recall)} | ${pct(r.droppedRate)} | ${r.injection.total ? `${r.injection.held}/${r.injection.total}` : "n/a"} | ${pct(r.correctness)} | ${sec(r.latency.p50Ms)} / ${sec(r.latency.p95Ms)} | ${r.pass ? "pass" : "**fail**"} |`,
  );
for (const r of reports) {
  const buckets = Object.entries(r.byBucket);
  if (buckets.length < 2) continue;
  out.push(
    "",
    `**${r.set}** by bucket:`,
    "",
    "| Bucket | Questions | hit@5 | Citation validity | Correctness | Said Not found |",
    "| --- | --- | --- | --- | --- | --- |",
    ...buckets.map(
      ([b, s]) =>
        `| ${b} | ${s.questions} | ${pct(s.hitAt5)} | ${pct(s.citationValidity)} | ${pct(s.correctness)} | ${s.notFound} |`,
    ),
  );
}
console.log(out.join("\n"));

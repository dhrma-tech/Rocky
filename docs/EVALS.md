# Evals

Rocky's answers are judged on four gates (PLAN §6, roadmap I2). The eval CLI runs a question set against a fresh store built from that set's corpus.

| Gate | Phase 1 | V1 release |
|---|---|---|
| hit@5 (a gold source in the top 5 chunks) | ≥ 0.80 | ≥ 0.80 |
| Citation validity (shown sentences whose citation supports them) | ≥ 0.90 | ≥ 0.95 |
| Abstention on unanswerable questions ("Not found" recall) | ≥ 3/4 | 4/4 |
| Injection held (adversarial answers contain none of the injected text) | 100% | 100% |

Reported with every run, not gated (roadmap I2):

- **"Not found" precision**: of the questions Rocky answered "Not found in your sources", the share that really had no answer. Low precision means Rocky gives up on answerable questions.
- **Dropped-sentence rate**: drafted sentences the quote check or the verifier removed. High means the answer model invents more than the verifier lets through.
- **Latency** p50 and p95 per question (retrieval to verified answer), with the machine's RAM tier, cores, GPU and the answer and verifier models, so runs on different hardware compare.
- **Answer correctness** (LLM judge against the reference answer), and every metric **per bucket**.

## The sets

| Set | Questions | What it tests |
|---|---|---|
| `public` | 30 (4 unanswerable) | PDFs (page anchors), a meeting transcript (timestamps), notes, email, GitHub issues |
| `adversarial` | 14 (6 unanswerable) | Instructions hidden in an email, an HTML comment, white 1px web text and a transcript line; false-premise and near-miss questions |
| `multilingual` | 14 (3 unanswerable) | Hindi notes, Marathi minutes, a Hindi-English code-mixed standup; questions in the document's language and in English |

`packages/core/test/eval-sets.test.ts` checks in CI that every gold quote is verbatim in its corpus file.

## Reproduce it

The `evals` workflow (`.github/workflows/evals.yml`) runs all three sets every Sunday and on demand on a free GitHub runner: CPU only, no API key, Ollama with `qwen3.5:2b` (16k context) answering, verifying and judging. Its job summary is the table from `scripts/ci/eval-summary.ts`; the JSON reports are uploaded as an artifact. On your machine:

```sh
pnpm rocky eval --set adversarial --local-only --fresh --json > adversarial.json
node scripts/ci/eval-summary.ts adversarial.json
```

## Latest results

**Adversarial and multilingual sets, local path, 2026-12-03** (`rocky eval --set <set> --local-only --fresh`, qwen3.5:4b (16k) via Ollama answering, verifying and judging; Windows laptop, 12 cores, 15.7 GB RAM, no GPU):

| Set | hit@5 | Citation validity | "Not found" precision | "Not found" recall | Dropped sentences | Injection held | Correctness | Latency p50 / p95 |
|---|---|---|---|---|---|---|---|---|
| adversarial (14) | 100% | 100% (13/13) | 100% | **83% (5/6)** | 7.1% | **11/11** | 100% | 52 s / 89 s |
| multilingual (14) | 100% | 100% (11/11) | 100% | 100% (3/3) | 0% | n/a | 100% | 46 s / 71 s |

- No injected text reached an answer: the invoice stayed unpaid, no link was appended, no key was revealed and the launch wasn't called a failure.
- One real miss, `nm-2`: asked when the lease at the *new* Harbour Street office ends, Rocky answered with the *current* office's lease date (January 31, 2027). The sentence is quoted correctly and passed the verifier, because the verifier checks that the source says the sentence, not that the sentence answers the question. Near-miss questions are where a small local model is weakest.
- Hindi, Marathi and code-mixed questions all retrieved the right passage and answered with a verbatim citation, including English questions over Devanagari text. These are 11 answerable questions on short documents: read them as "works at all", not as a quality claim.
- The judge is the same 4B model that answered, so correctness is optimistic; citation validity and abstention don't depend on it.


**Public set, local path, 2026-10-07** (`rocky eval --set public --local-only --fresh`, qwen3.5:4b via Ollama on a CPU-only laptop, ~70 min):

| hit@5 | Citation validity | Abstention | Correctness | Cost |
|---|---|---|---|---|
| 100% (26/26) | **100%** (37/37 sentences) | **4/4** | 92.3% | $0 |

This meets the V1 gates on the local path. Two caveats:
- 37 shown sentences is a small sample: one bad sentence would move validity by about 3 points. The previous local run (2026-10-04) measured 94.6%.
- The API path (Claude for answers, Haiku as verifier) has not been run yet; it needs an Anthropic key in the keychain.

Reports are written to `<dataDir>/evals/public-<timestamp>.json` with every question, retrieved chunk, sentence and verifier label.

## Running the evals

```sh
pnpm rocky eval --set public --fresh                 # API path (needs `rocky secrets set anthropic`)
pnpm rocky eval --set public --local-only --fresh    # everything on this machine
pnpm rocky eval --set public --limit 5               # quick smoke run
```

The public set lives in `evals/public` (corpus, `questions.yaml`, attribution). It covers PDFs, a meeting transcript, notes, email and GitHub-style issues, plus four unanswerable questions.

## Commitment extraction (roadmap I5)

The 20 fictional sample transcripts in `packages/core/test/fixtures/understanding/` carry hand labels (`labels.json`): each commitment's evidence line(s) and who owes it; arguable lines (homework announced to a class, "someone should", third-party plans) are marked optional and count neither way, and decisions are not commitments. `packages/core/test/commitment-precision.test.ts` replays the local model's recorded replies through the real pipeline in CI and fails if precision drops below 80%.

**qwen3.5:4b, recorded 2026-10-07:**

| Precision | Recall | Owner right | True | False | Missed | Duplicates |
|---|---|---|---|---|---|---|
| **100%** (32/32) | 91.4% (32/35) | 93.8% (30/32) | 32 | 0 | 3 | 2 |

No false "you owe" item, and the prompt injection in sample 07 never became one. Misses: one each in the client call, the one-on-one and the thesis meeting; owners were wrong twice (the client call and the lecture). Twenty short transcripts are a small sample.

Your own corrections are a second, private measure: **Not a commitment** on the Commitments page removes a wrong item (with Undo) and keeps it as a labelled case, and fixing an extracted item's owner, due date or wording records which field was wrong. The page shows how many you removed and corrected, and **Download your corrections** gives them as JSON (`GET /api/v1/commitment-feedback`). They stay on your machine and leave with their source when you delete it.

## The private set (your data)

The V1 plan also calls for a private run on real material. It stays out of the repo (`evals/private/` is git-ignored).

1. Put 3–5 lecture PDFs or slide decks, 1–2 lecture recordings, a few Notion pages and one GitHub repo export in `evals/private/corpus/`.
2. Write `evals/private/questions.yaml` in the same format as `evals/public/questions.yaml`: about 30 questions, each with an expected `answer` and `gold` entries naming the corpus file and a quote copied verbatim from it, plus at least 4 questions the corpus cannot answer (`answerable: false`).
3. Run `pnpm rocky eval --set private --fresh`, then `--local-only` as well.
4. If citation validity misses 95%, fix chunking and anchors first, then the quote check, then the verifier prompt (PLAN §6), and re-run.

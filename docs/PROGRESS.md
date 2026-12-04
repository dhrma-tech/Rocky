# Progress

| Date | Phase | Change | Verified by |
| --- | --- | --- | --- |
| 2026-10-08 | Step 1 | Inventory; `IMPLEMENTATION_PLAN.md`, `DECISIONS.md`, `PROGRESS.md` created. No code changed. | n/a (docs only) |
| 2026-10-08 | P1 / I1 | Connector host process holds connector tokens (daemon keychain view refuses them); per-connector egress allowlist on the SDK client and the host's global fetch; connector `tier` field; proposals carry provenance and strict review needs an acknowledgement (API, CLI, UI); one-time codes and sign-in links masked in mail and chat; PDF and web-page injection fixtures. | `pnpm typecheck` ok; `pnpm lint` ok (331 files); `pnpm test` 82 files, 579 passed, 1 skipped; `pnpm test:security` 16 files, 135 passed; `build:web`, `build:landing` ok; real host entry forked against a temp data dir (setup state in 1.3 s). |
| 2026-10-08 | P1 / M3, A2, M1 | Tier badges on connector cards and drawer; README tier table kept in sync by a test; nightly `live-connectors` workflow (health + one batch for the five candidates, skips without secrets); plain rate-limit and expired-token messages; landing and README repositioned (Install from GitHub, memory and approval layer, local default, API key optional); `docs/ROCKY-VS-CLOUD-AGENTS.md`. | `pnpm typecheck` ok; `pnpm lint` ok (333 files); `pnpm test` 83 files, 584 passed, 1 skipped; `build:web`, `build:landing` ok; `node apps/daemon/scripts/live-connectors.ts` prints five SKIP lines and exits 0. |
| 2026-10-08 | P1 / EV | Typed event union (message, status, receipt, approval, memory, error) in `events` (migration 006, reversible; `rocky db rollback --to N`); emitted by actions, connector syncs and jobs; `GET /api/v1/events` SSE replays after `Last-Event-ID`; `/events/page`; web `subscribeEvents`. | typecheck, lint ok; `pnpm test` 85 files, 593 passed; rollback 6→5 smoke-tested on a temp data dir. |
| 2026-10-08 | P1 / A4 | Rules and grants (block/ask/allow, ask first wins, allow needs type + condition + end date ≤ 90 days, never send/delete/strict); 10 s Undo hold and daemon `ActionScheduler`; `/rules` API; `rocky rules`; action class (gcal invites with guests = send); migration 007 (reversible). | typecheck, lint ok (343 files); `pnpm test` 87 files, 607 passed, 1 skipped; `test:security` 17 files, 147 passed; builds ok; `rocky rules list/preview` smoke-tested. |
| 2026-10-08 | P1 / UI foundation | `@rocky/tokens` (spec tokens, light/dark, contrast tests); legacy alias layer; CSF story catalog (D-033); Playwright + axe in Edge; base components; one-value status system (eleven states). | 37 token tests; story run: axe clean in light and dark, 44px targets, no third-party requests. |
| 2026-10-08 | P1 / agent UI + screens | Run reducer, receipt, timeline, ledger row, task card, tool-call block, approval card (M2), rule editor; app shell; Today, Approvals, Tasks, Ledger, run page; deny note; `/events/page?tail`. | typecheck, lint ok (381 files); `pnpm test` 90 files, 653 passed, 1 skipped; `test:security` 17 files, 148 passed; `build:web` (main chunk 121.7 kB gzip), `build:landing` ok; Playwright 8 passed: 5 screens x 4 states x 360/768/1280 with axe and no sideways scroll, engine-down, keyboard-only pass, all stories. |
| 2026-11-24 | P3 / M4, X2 | Write-up of `7704bdc` (local-first routing, outbound preview, sensitive tags, one-use consent checked by ProviderGate): D-068, plan status columns brought up to date (33 rows). Fixed on the way: the Slack sync test used the real clock and failed once its fixture dates aged past `backfillDays`; it now pins the date. | `pnpm lint` ok (482 files); `pnpm typecheck` ok; unit 86 files, 617 passed; `test:security` 22 files, 185 passed; spikes 14 passed, 1 skipped; `test:e2e` 48 passed (a first run under load lost tests and passed on a clean rerun). |
| 2026-12-03 | P3 / A11 | Read-only web capture in a one-shot browser process (Edge, Chrome or Playwright Chromium; no sign-in, GET/HEAD to public unblocked hosts only, self-started navigations answered 204), snapshots as cited untrusted `web` documents with text/HTML/screenshot hashes (migration 013, reversible), `/web/captures` + `/web/snapshots` routes, screen 9 snapshot viewer at `/web`, blocked sites in Settings › Privacy (D-069). | typecheck, lint ok (491 files); unit 87 files, 620 passed; `test:security` 24 files, 228 passed; spikes incl. a real Edge capture passed; e2e web screen at 4 states x 3 widths with axe + interaction test passed. |

## P1 report

Done: I1 (connector host, egress allowlist, strict review, one-time-secret stripping, PDF/web fixtures), M3 tiers, A2 nightly workflow, M1/X2/X3 copy and comparison page, typed event stream with replay, A4 rules and grants with the 10 s Undo hold, design tokens, story catalog and UI test harness, base and agent components, shell, Today, Approvals, Tasks, Ledger, run page.

Not done in P1: the remaining base components (listed in the plan), the command palette, the mobile tab bar (P3), a written screen-reader pass (only axe and a keyboard pass ran), live connector passes (need test accounts).

Deviations: Ladle replaced by a CSF catalog (D-033, flagged); Projects, Memory, Files, Help, Notifications not in the nav until built (D-037); no Pause/Stop on runs (D-038); ledger not virtualised (D-036).

Manual checks for the owner: run `pnpm dev` with the daemon; approve a draft and press Undo within 10 s; approve one from a mail thread (needs the source checkbox); make an "Always allow" rule and see the next matching proposal approved and held; deny with a note and find it in the ledger payload; stop the daemon and confirm the banner and read-only page; check dark mode; try J/K on Approvals and the Ledger.

## Current phase

P4 done on `main` except items that need the owner (see "P4 status" below).

## Known limits

- I1 egress guard is in-process (raw sockets bypass it) and both processes run as the same OS user (D-023, D-026).
- The strict-review UI is a checkbox on the current approval card; the M2 card replaces it later in P1.
- A2: no connector can be promoted to supported until the owner adds test-account secrets; Google test-mode refresh tokens expire after 7 days.

## P2 status (2026-10-13)

Shipped on `main`: I3 autostart + daily backups, M5 encryption by default, A8 model fit/bench (8.4 tok/s, ~105 s per cited answer here), A9 sample workspace, A5 memory profile, A6 routine files + auto-pause, A1 desktop app, installers and first-run model (D-050, D-051), screens Onboarding (D-048), Projects, Memory, Settings (spec 18), Chat/workspace (D-053), Background (D-054) and Task history (D-055), command palette (D-056), Help (D-057), Profile (D-058), Files (D-059) the Integrations restyle (D-060) and Task creation (D-061), base components (select, checkbox, radio, segmented, table, modal, progress, avatar).
Verified 2026-10-13: typecheck, lint; `pnpm test` 736 passed, 1 skipped; `test:security` 18 files, 157 passed; `test:e2e` 34 passed (every P2 screen in four states at 360/768/1280 with axe, plus interaction tests); `build:web` ok.
Left in P2: A1 Docker fallback (D-052, owner decision). Every P2 screen is built.
Open: possible `rocky/db-key` keychain entry from a test run; flaky brief test (~1 in 6); one e2e run under heavy load failed once and passed on rerun (not identified); macOS/Linux autostart and builds unverified.

## P3 status (2026-10-25)

Shipped on `main`: Notifications (UI spec 16), the phone layout (UI spec 23, D-063), phone access over Tailscale with pairing and the PWA (D-064), ntfy from the channel host (D-065), the Telegram bot (D-066), A7 heads-ups (D-067).
Verified 2026-10-25: typecheck, lint (477 files); unit 85 files, 614 passed; `test:security` 21 files, 174 passed; spikes 14 passed, 1 skipped; `test:e2e` all passed (one full run lost 23 tests when Windows ran out of resources (0xC0000142) and the Vite server died; those 23 passed on rerun). Run the vitest projects one at a time here: together they die with "Zone Allocation failed" (out of commit memory), not a test failure. Fixed on the way: notification preferences' optimistic save now cancels an in-flight settings fetch; the axe check waits for finite animations (a toast fading in read as low contrast).
M4 + X2 shipped in `7704bdc`, written up 2026-11-24 (D-068). A11 + the browser snapshot viewer shipped 2026-12-03 (D-069). **P3 is done.**
Unverified: a real phone over a real tailnet, a live ntfy delivery, a live Telegram bot.

## P4 status (2026-12-03)

Shipped on `main`: I7 supply-chain hygiene and threat model (D-070), I2 reproducible eval with adversarial and multilingual sets and a weekly CI run (D-071), I4 visible verification (D-071), D2 receipts: audit export, offline verify, evidence packs, head anchoring (D-072), D1 MCP trust gateway (D-073), I5 commitment precision and corrections (D-074), D6 commitments from mail and chats and who-owes-whom (D-075), D4 ChatGPT and Claude imports (D-076), D3 `ask_verified` (D-077), D7/M6 study path and the landing on spec tokens (D-078), screen 22 empty states (D-079). P3 closed with A11 (D-069).
Measured here (qwen3.5:4b, CPU only): adversarial set 14 questions, injection 11/11, "Not found" recall 5/6; multilingual 14/14; commitments precision 100%, recall 91.4% on 20 labelled transcripts.
Left, all needing the owner: A2 live connector passes (test-account secrets), A3 checks on a real phone, ntfy and Telegram, A1 Docker (D-052) and macOS/Linux builds, I6 speech (consented Hindi/Marathi recordings), a real ChatGPT and Claude export to confirm D4's parsers, publishing the audit anchor repo and listing Rocky in MCP directories.


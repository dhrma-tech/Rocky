<p align="center">
  <a href="#run-locally">
    <img src="docs/readme/hero.webp" alt="Rocky: the word Rocky and the line Your work, remembered and cited., next to a screenshot of the Rocky website with an Ask box and sample questions." width="100%">
  </a>
</p>

<h1 align="center">Rocky</h1>

<p align="center">
  <b>Your work, remembered and cited.</b><br>
  <a href="#run-locally"><b>Run it locally →</b></a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#limits">Limits</a>
</p>

<p align="center">
  <img alt="Local-first" src="https://img.shields.io/badge/local--first-Ollama_+_SQLite-e2736b?style=flat-square&labelColor=1d1b26">
  <img alt="12 connectors (experimental)" src="https://img.shields.io/badge/connectors-12_experimental-e2736b?style=flat-square&labelColor=1d1b26">
  <img alt="MCP server" src="https://img.shields.io/badge/MCP-read--only_server-e2736b?style=flat-square&labelColor=1d1b26">
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-8a8f98?style=flat-square"></a>
</p>

<!-- product-summary:start -->
Rocky is a local-first, open-source memory and approval layer for your work, aimed at students and developers. It remembers your meetings, lectures, messages, documents and apps, answers with verified citations (or says "Not found in your sources"), drafts changes, and waits for your approval before anything is written. Local models run where possible and your own API keys where they help; local-only mode blocks every outbound model call.
<!-- product-summary:end -->

![Rocky: the website hero, Your work, remembered and cited., with an Ask box, a local model toggle, sample questions and source chips for meetings, mail and docs.](docs/readme/screenshot-main.webp)

## What it does

| Feature | What you get |
| --- | --- |
| **Verified Ask** | Answers over your local files, connectors and imported chat exports. Every claim is cited and checked against its source; each citation quotes the passage it came from. |
| **Meetings and lectures** | Local transcription, then a summary, commitments and decisions. The browser recorder captures your microphone and a shared tab or screen as two channels, "You" and "Others". |
| **Connectors** | **12** connectors, all experimental today: Gmail, Google Calendar, Google Drive, GitHub, Notion, Slack, Linear, Todoist, Asana, Apple Calendar (CalDAV), PostHog, plus link-only Notion Calendar. |
| **Chat exports** | Import WhatsApp, Discord, Instagram, X, LinkedIn, ChatGPT and Claude exports (media inside is skipped). |
| **Approval queue** | Every write to your apps waits until you approve the exact payload shown, and every step lands in an append-only, hash-chained audit log. Email is never sent automatically. |
| **Notebooks and study** | Course and project notebooks are scopes over one store, so cross-notebook questions work; `rocky study --quiz` quizzes you. |
| **Routines and briefs** | Scheduled routines and briefs from what Rocky has stored. |
| **MCP server** | Read-only memory tools for Claude Code or any MCP client, over stdio or Streamable HTTP. |
| **Privacy controls** | Local-only mode, an API spending cap of **$10** a month by default, keys in the OS keychain, and opt-in store encryption. |

## Screens

<table>
  <tr>
    <td width="100%"><img src="docs/readme/screenshot-demo.webp" alt="Ask. Cite. Draft. Approve.: a sample question about a vendor renewal answered from a team sync, with Ask, Cite, Draft and Approve steps. The page labels it fictional sample data."></td>
  </tr>
</table>

## Run locally

These steps take a new Windows machine to a cited answer. macOS and Linux work the same way; only the whisper and ffmpeg downloads from `doctor --fix` are Windows-only (install them yourself elsewhere).

Needs Git, Node.js 22.18 or newer (24 LTS recommended), pnpm 10 (`npm install -g pnpm@10`) and [Ollama](https://ollama.com/download).

```bash
ollama pull nomic-embed-text   # embeddings (~270 MB)
ollama pull qwen3.5:4b         # the local answer model (a few GB); skip if you will only use an API key

git clone https://github.com/dhrma-tech/Rocky.git
cd Rocky
pnpm i
pnpm rocky doctor --fix        # downloads pinned whisper-cli, its model and ffmpeg (Windows x64); creates the 16k-context local model
pnpm rocky doctor              # every line should say pass or warn; each failure prints its fix

pnpm rocky ingest evals/public/corpus                      # a small sample corpus that ships with the repo
pnpm rocky ask --local-only "What do economists mean by demand?"

pnpm build:web
pnpm rocky daemon              # API and UI on http://127.0.0.1:7337 (leave it running)
pnpm rocky open                # in a second terminal: prints a one-time sign-in link
```

Then open the sign-in link; the app runs at http://127.0.0.1:7337. `pnpm dev` runs the daemon and the Vite dev server (http://127.0.0.1:5173) in watch mode.

On a CPU-only laptop a local answer takes a minute or two. For faster, stronger answers, store an Anthropic key (`pnpm rocky secrets set anthropic`, input hidden) and drop `--local-only`. Little space on C:? Set the user environment variable `OLLAMA_MODELS` to a folder on another drive and restart Ollama before pulling. Rocky keeps its data in `%APPDATA%\Rocky`; pass `--data-dir` to every command or set `ROCKY_DATA_DIR` to use another drive.

A desktop app for Windows, macOS and Linux is also built from this repo: see [docs/INSTALL.md](docs/INSTALL.md).

<details>
<summary>Troubleshooting</summary>

- `pnpm` not found: open a new terminal after installing it.
- `doctor` says Ollama is unreachable: start the Ollama app; it listens on 127.0.0.1:11434.
- `ask` says the model is missing: run `ollama pull qwen3.5:4b`, then `pnpm rocky doctor --fix` again.
- An answer is "Not found": run `pnpm rocky ingest <folder>` first; Rocky only answers from what it has stored.

Development: `pnpm test`, `pnpm lint`, `pnpm typecheck`. See [CONTRIBUTING.md](CONTRIBUTING.md).

</details>

<details>
<summary>CLI reference</summary>

Ask over your own files:

```bash
pnpm rocky ingest ~/Notes                  # import a file or folder
pnpm rocky watch add ~/Notes               # or keep a folder in sync (needs the daemon)
pnpm rocky ask "What did we decide about pricing?"
pnpm rocky ask --local-only "…"            # never leaves this machine
pnpm rocky secrets set anthropic           # API key into the OS keychain (input hidden)
pnpm rocky audit verify                    # check the append-only audit log's hash chain
```

Meetings and lectures (web UI, Meetings, or the CLI):

```bash
pnpm rocky import lecture.mp4                          # transcribe locally, then extract summary, commitments, decisions
pnpm rocky import call.m4a --kind meeting --no-wait    # leave the work to the running daemon
```

Connectors (web UI, Connectors, or the CLI; setup steps in [docs/SETUP-CHECKLIST.md](docs/SETUP-CHECKLIST.md)):

```bash
pnpm rocky connectors add github --repos owner/name
pnpm rocky connectors secret github token        # fine-grained PAT, input hidden, kept in the keychain
pnpm rocky connectors add notion && pnpm rocky connectors secret notion token
pnpm rocky connectors google-client client_secret.json && pnpm rocky connectors add gmail
pnpm rocky connectors connect gmail              # Google sign-in in the browser (shared by Calendar and Drive)
pnpm rocky connectors sync                       # or let the daemon sync every few minutes
pnpm rocky daemon install                        # start the daemon at sign-in (Windows, macOS, Linux; no admin)
```

Approvals (web UI, Actions, or the CLI):

```bash
pnpm rocky actions list --status draft
pnpm rocky actions approve <id>            # shows the payload and its hash, then asks; --yes for scripts
pnpm rocky actions run <id>
```

Chat exports:

```bash
pnpm rocky import "WhatsApp Chat - Sam.zip"      # also: Discord, Instagram, X, LinkedIn, ChatGPT, Claude exports
```

Memory from Claude Code (or any MCP client):

```bash
claude mcp add rocky -- node /path/to/Rocky/apps/cli/src/index.ts mcp
# then ask Claude Code: "search my Rocky memory for what we decided about pricing"
```

Tools: `search_memory`, `search_notebook`, `get_document`, `list_commitments`, `list_decisions`, `list_notebooks`. The tools are read-only and every result is wrapped as untrusted data. Local-only documents and notebooks are hidden, and in local-only mode every tool refuses (`mcp.allowLocalOnly: true` in `rocky.yaml` overrides both). The daemon also serves the same tools over Streamable HTTP at `/api/v1/mcp` with the install token (`rocky mcp --http`).

More: `rocky sync`, `rocky study [notebook] [--quiz]`, `rocky record --consent` (microphone; tab audio needs the web UI), `rocky templates list | eject <pack>`, `rocky routines`, `rocky brief`. Evals: `pnpm rocky eval --set public [--local-only]` runs the 30-question public set and checks the Phase 1 gates.

</details>

## How it works

One daemon, one SQLite memory, five modules: Capture, Memory, Assistant, Notebooks and Actions. Answers are verified with a deterministic quote check plus a verifier pass. All network model calls go through one gate that enforces local-only mode and the budget cap, and every external write goes through one action service whose approval is bound to the payload hash. Connector code and tokens run in a separate connector host process, and each connector can reach only the hosts it declares ([docs/SECURITY.md](docs/SECURITY.md)).

| Layer | Tech |
| --- | --- |
| Daemon and API | Node.js 22.18+ (runs `.ts` directly), Hono |
| Memory | SQLite (better-sqlite3) with sqlite-vec, Ollama embeddings |
| Models | Ollama locally; Anthropic, Google and OpenAI-compatible providers via the AI SDK |
| Web UI | React, Vite, TanStack Router and Query, Tailwind CSS |
| Desktop | Electron |
| Capture | whisper-cli and ffmpeg for local transcription |
| Interop | MCP server (`packages/mcp`) |

```text
apps/daemon apps/web apps/cli apps/landing
packages/core packages/contracts packages/connector-sdk packages/connectors packages/mcp packages/importers
templates/ evals/ docs/
```

Plan and status: [docs/PLAN.md](docs/PLAN.md). How it compares with hosted agents, in checkable facts: [docs/ROCKY-VS-CLOUD-AGENTS.md](docs/ROCKY-VS-CLOUD-AGENTS.md). The website lives in [`apps/landing`](apps/landing) (`pnpm --filter ./apps/landing dev`).

## Limits

- V1 is complete, but this is early software.
- Connector tiers are honest: **supported** means a nightly live test against a real account passes; **experimental** means tested only against recorded fixtures; **link-only** means no data access of its own. No connector is supported yet. The nightly live tests (`.github/workflows/live-connectors.yml`) need dedicated test accounts; Gmail, Google Calendar, Google Drive, GitHub and Notion are first in line.
- The desktop app is unsigned and so far tried by hand only on Windows.
- Recording: no diarization beyond You and Others; system audio needs "Share system audio" (entire screen) or "Share tab audio"; on macOS and Linux system audio support varies (tab audio works); no live captions. Recording laws differ by place; the consent prompt is a reminder, not legal compliance.
- Local answers on a CPU-only laptop take a minute or two.
- There is no hosted version; the screenshots show the project website in `apps/landing`.
- Upcoming in V2: connecting Rocky's memory to [Steve](https://github.com/dhrma-tech/Steve)'s AI departments, so founders get a cited company memory that agents can act on.

## Credits

Built by **Dharmaraj Aparadh** ([@dhrma-tech](https://github.com/dhrma-tech)).

## License

Apache-2.0. See [LICENSE](LICENSE).

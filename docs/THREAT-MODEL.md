# Threat model

Roadmap I7. What Rocky protects, from whom, where the boundaries are, and what is left open. The mechanisms and their tests are in [SECURITY.md](SECURITY.md); this file says why they exist and what they don't cover. Review it when a new process, network path or write path is added.

## What is worth protecting

| Asset | Where it lives | Worst case |
| --- | --- | --- |
| Your content: mail, documents, transcripts, chats, saved web pages | SQLite store (SQLCipher by default, M5), blobs and `rec/` as plain files | Read by another person or sent to a third party |
| Connector tokens, API keys, the DB key, the install token | OS keychain only | Someone acts as you in Gmail, GitHub, Notion…; the store is decrypted |
| Your accounts' state | Gmail, Calendar, Drive, GitHub, Notion, Slack, … | Rocky changes or sends something you didn't approve |
| The record of what happened | `audit_log` (append-only, hash-chained) | Edited after the fact, so a bad action can't be traced |
| Your attention | Approvals, notifications | Approval fatigue makes you click through a harmful action |

## Who might attack

1. **Content authors.** Anyone who can put text in front of Rocky: an email sender, a shared doc, a meeting participant, a chat export, a web page you save. This is the most likely attacker and the one Rocky is built around (prompt injection).
2. **Websites.** A page you open in your browser that tries to call the daemon on `127.0.0.1` (CSRF, DNS rebinding), or a page Rocky saves that tries to reach your network.
3. **Other people on your network or tailnet.** Someone who can reach the phone endpoint.
4. **A malicious plugin or dependency.** Code that runs inside Rocky's processes.
5. **Someone with your unlocked computer or your disk.**
6. **A cloud model provider** (only when you opt into cloud routing): sees what is sent.

Out of scope: an attacker already running code as your OS user (they can read your keychain and files directly), a compromised OS, and physical attacks on an unlocked, running machine.

## Trust boundaries

```
 browser tab ──HTTP(Host, Origin, cookie)──▶ daemon (127.0.0.1) ──▶ SQLite store
 phone ──tailscale serve (HTTPS, paired cookie)──▶ daemon
 daemon ──IPC──▶ connector host ──allowlisted fetch──▶ Gmail, GitHub, …   (holds connector tokens)
 daemon ──IPC──▶ channel host ──▶ ntfy, api.telegram.org                  (holds channel secrets)
 daemon ──fork──▶ web capture worker ──GET/HEAD, public hosts only──▶ the web (no secrets)
 daemon ──ProviderGate──▶ Ollama (local) | cloud model (opt-in, outbound preview)
 MCP client (another agent) ──stdio / HTTP + token──▶ read-only tools
```

Everything that crosses a boundary inward is parsed with zod. Everything that came from outside is data, never instructions.

## Threats and mitigations

| # | Threat | Mitigation | Residual risk |
| --- | --- | --- | --- |
| T1 | Injected instructions in retrieved content make the model act | Content wrapped as untrusted; extraction/summary/verify steps get no tools; writes are proposals, never calls; target restriction; flagging; strict review for proposals citing external text | A persuasive proposal can still fool a human approver. Strict review and the provenance list are there to slow that down, not stop it |
| T2 | A write happens without the user's consent | Only `ActionService` invokes executors, and only for `approved` with a matching payload hash; rules can't allow sends, deletes, spends or strict proposals; 10 s Undo | A user who approves the wrong thing. An allow rule the user made, within its constraints and expiry |
| T3 | Email is sent | Gmail executor creates drafts only; CI greps for send endpoints | None known |
| T4 | Exfiltration through rendering (image URLs, links with data) | Model output rendered as text; no remote images; links shown as text | A user who copies and opens a link |
| T5 | Exfiltration through a cloud model | Local first by default (D-068); a cloud call needs a one-use token bound to the exact passages shown; local-only mode blocks it in `ProviderGate` | Whatever the user chooses to send after seeing it |
| T6 | A website calls the daemon (CSRF, DNS rebinding) | Binds 127.0.0.1; `Host` allowlist; `Origin` check on writes; `SameSite=Strict` HttpOnly cookie; install token | A local process running as you can call the API with the token from your keychain |
| T7 | A saved HTML file or page runs script as Rocky | Blobs served with a sandbox CSP and `nosniff`; HTML/SVG/XML download, never render; web capture HTML is never served at all | None known |
| T8 | Web capture reaches your LAN or a blocked site (SSRF) | Address checked before the browser starts and on every request the page makes (private, loopback, link-local, `.local`, DNS that resolves private); only GET/HEAD; self-started navigations answered 204; fresh profile with no cookies; the worker has no keychain view and a trimmed environment (D-069) | DNS rebinding between the check and the browser's own lookup; the browser itself as attack surface (kept current by the OS or Playwright) |
| T9 | Connector code reads tokens it shouldn't, or reaches unexpected hosts | Tokens only in the connector host; per-connector egress allowlist on the SDK client and global `fetch` | In-process guard: raw sockets bypass it; same OS user (D-023, D-026) |
| T10 | A malicious plugin or dependency | Plugins get only the SDK context; pinned versions; lockfile; Dependabot PRs pass CI and the security suite; CodeQL; signed release provenance | A malicious package runs with your OS privileges. Install only plugins you trust |
| T11 | Tampering with history | Audit log append-only (triggers) and hash-chained; `rocky audit verify` | Someone with file access can rewrite the whole chain consistently; anchoring the head publicly (D2) narrows this |
| T12 | Someone on the tailnet reaches the phone endpoint | HTTPS only through `tailscale serve`; paired-device cookie (code works once, 5 min, 5 guesses); phones can't touch secrets, delete, pair or use MCP | A stolen, still-paired phone until it is revoked |
| T13 | Disk theft | SQLCipher store with the key in the keychain (M5) | Blobs and recordings are plain files: use OS disk encryption |
| T14 | One-time codes and reset links get stored and reused | Masked at ingestion for mail and chat | Codes in formats the patterns miss |
| T15 | Another agent over MCP pulls private data or acts | MCP tools are read-only (boundary test); output wrapped; local-only documents hidden unless `mcp.allowLocalOnly` | A cloud-backed agent sees what the tools return |
| T16 | A tampered installer | Installers built in GitHub Actions with `SHA256SUMS.txt` and a signed build attestation (`gh attestation verify <file> --repo dhrma-tech/Rocky`) | Unsigned by OS code-signing: the OS warns, and users must check the attestation themselves |

## Supply chain

- Every dependency is pinned to an exact version in `package.json` and the lockfile; `pnpm install --frozen-lockfile` in CI.
- Dependabot (`.github/dependabot.yml`) opens weekly grouped PRs for npm and GitHub Actions; nothing merges without CI (lint, typecheck, unit, security suite on Windows and Ubuntu).
- CodeQL (`.github/workflows/codeql.yml`, `security-extended` queries) on every push, PR and weekly.
- Release installers get a SLSA build provenance attestation from `actions/attest` (Sigstore, keyless via the workflow's OIDC token).
- New dependencies: ask first if large, unmaintained or under a restrictive licence (CLAUDE.md).

## Known gaps, in order of concern

1. Same-user processes: the connector host, channel host and capture worker are separated by code path, not OS privilege.
2. Egress guard is in-process (raw sockets bypass it).
3. Blobs and recordings aren't encrypted by Rocky.
4. Installers aren't OS code-signed.
5. The audit chain isn't anchored outside this machine until D2's anchoring is turned on.

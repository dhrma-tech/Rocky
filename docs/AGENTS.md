# Rocky for other agents (MCP trust gateway)

Roadmap D1, decision D-073. Any agent that speaks MCP can use Rocky in two ways:

| | Read-only | As a registered agent |
|---|---|---|
| Tools | `search_memory`, `search_notebook`, `list_notebooks`, `get_document`, `list_commitments`, `list_decisions`, `ask_verified` | the same, plus `propose_action` and `get_receipt` |
| Credential | none over stdio; the install token over HTTP | its own agent token |
| Can it change anything? | No | It can put a proposal in **Approvals**. Nothing runs until you approve the exact payload. |

Every result is wrapped as untrusted data, and documents you marked local-only are never shared.

## Verified mode: `ask_verified`

Instead of reading passages and summarising them itself, an agent can ask Rocky. `ask_verified` runs Rocky's own pipeline on this computer: retrieve, draft cited sentences, check each quote word for word against its source, then a verifier pass. The agent gets the sentences that passed, each with its numbered quote, and how many were dropped, or exactly "Not found in your sources." It never goes to a cloud model, and an answer that rests on a local-only document is withheld. On a laptop CPU it takes about a minute.

## Register an agent

In the app: **Settings › Other agents › Add an agent**. Pick the tools it may propose for (GitHub, Notion, …) and the kinds of change (create and change by default; send, delete and spend only if you tick them). The token is shown once.

From a terminal:

```sh
rocky agents add "Claude Code" --connectors github,notion     # prints the token once
rocky agents list
rocky agents revoke <id>
```

## Connect it

**Claude Code over HTTP** (the daemon must be running):

```sh
claude mcp add --transport http rocky-agent http://127.0.0.1:7337/agent/mcp --header "Authorization: Bearer rk_agent_…"
```

**Any MCP client over stdio**: run `rocky mcp` with the token in the environment, never as an argument (other users can read the process list):

```sh
ROCKY_AGENT_TOKEN=rk_agent_… rocky mcp
```

For a client configured with a command and environment variables, the command is `rocky mcp` (or `pnpm rocky mcp` in a source checkout) and the variable is `ROCKY_AGENT_TOKEN`.

**Any MCP client over Streamable HTTP**: endpoint `http://127.0.0.1:<port>/agent/mcp`, header `Authorization: Bearer <agent token>`. The endpoint answers only on this computer and refuses browsers (any request with an `Origin` header).

## What a proposal goes through

1. `propose_action` with an action type in the agent's scope, the payload, and the chunk ids of the passages that motivate it (from `search_memory` or `get_document`). A quote the agent gives must be in the passage, or Rocky uses the passage's own words.
2. Rocky checks the scope (connector and kind of change), that each cited passage exists and isn't local-only, and the payload against the action's schema. Refusals are audited without the payload.
3. The proposal lands in Approvals as a draft marked "Proposed by another agent". It always gets strict review: approving it needs "I checked where this came from", and no rule can approve it for you.
4. The agent gets a receipt: proposal id, status, payload SHA-256 and the audit rows. `get_receipt` reads it again later (only for that agent's own proposals). The full evidence pack is yours: **Approvals › Raw payload and hash › Evidence**, or `rocky audit evidence <id>`.

Email is never sent, only drafted, whoever proposes it.

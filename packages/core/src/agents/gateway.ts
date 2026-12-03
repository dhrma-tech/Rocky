import { randomBytes } from "node:crypto";
import type { ActionClass, ActionRecord, Citation } from "@rocky/contracts";
import { ulid } from "ulid";
import { z } from "zod";
import type { ActionRegistry } from "../actions/registry.ts";
import type { ActionService } from "../actions/service.ts";
import { ActionError } from "../actions/types.ts";
import { appendAudit } from "../audit/append.ts";
import { sha256 } from "../store/blobs.ts";
import type { Db } from "../store/db.ts";

/**
 * The MCP trust gateway (roadmap D1, D-073). Another agent (Claude Code, an open-source agent)
 * holds a per-agent token scoped to connectors and action classes. Through Rocky's MCP server it
 * may propose an action into the approval queue and read the receipt of its own proposals.
 * Nothing runs until the user approves the exact payload; agent proposals always get strict
 * review and no rule can approve them. Tokens are stored as SHA-256 only and shown once.
 */

export const AGENT_TOKEN_PREFIX = "rk_agent_";
const TOKEN = /^rk_agent_[A-Za-z0-9_-]{43}$/;

const ACTION_CLASSES = ["write", "send", "spend", "delete"] as const;
export const AgentCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** Connector ids the agent may propose for (e.g. "github", "gmail"); at least one. */
    connectors: z.array(z.string().min(1).max(40)).min(1).max(30),
    /** Kinds of change it may propose. Default: write only (no send, delete or spend). */
    actionClasses: z.array(z.enum(ACTION_CLASSES)).min(1).default(["write"]),
  })
  .strict();
export type AgentCreate = z.input<typeof AgentCreateSchema>;

export interface McpAgent {
  id: string;
  name: string;
  connectors: string[];
  actionClasses: ActionClass[];
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

interface Row {
  id: string;
  name: string;
  connectors: string;
  action_classes: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

const toAgent = (r: Row): McpAgent => ({
  id: r.id,
  name: r.name,
  connectors: JSON.parse(r.connectors) as string[],
  actionClasses: JSON.parse(r.action_classes) as ActionClass[],
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
});

export class GatewayError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Registers an agent. The token is returned once; only its hash is kept. */
export function createAgent(
  db: Db,
  input: AgentCreate,
  now = Date.now(),
): { agent: McpAgent; token: string } {
  const a = AgentCreateSchema.parse(input);
  const id = ulid(now);
  const token = `${AGENT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  db.prepare(
    `insert into mcp_agents (id, name, token_hash, connectors, action_classes, created_at)
     values (?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    a.name,
    sha256(token),
    JSON.stringify([...new Set(a.connectors)]),
    JSON.stringify([...new Set(a.actionClasses)]),
    now,
  );
  appendAudit(db, {
    eventType: "agent_created",
    actor: "user",
    subjectType: "agent",
    subjectId: id,
    meta: { name: a.name, connectors: a.connectors, actionClasses: a.actionClasses },
    at: now,
  });
  return { agent: getAgent(db, id) as McpAgent, token };
}

export function getAgent(db: Db, id: string): McpAgent | null {
  const r = db.prepare("select * from mcp_agents where id = ?").get(id) as Row | undefined;
  return r ? toAgent(r) : null;
}

export function listAgents(db: Db): McpAgent[] {
  return (db.prepare("select * from mcp_agents order by created_at desc").all() as Row[]).map(
    toAgent,
  );
}

export function revokeAgent(db: Db, id: string, now = Date.now()): McpAgent {
  const n = db
    .prepare("update mcp_agents set revoked_at = ? where id = ? and revoked_at is null")
    .run(now, id).changes;
  const a = getAgent(db, id);
  if (!a) throw new GatewayError("NOT_FOUND", `No agent ${id}`);
  if (n)
    appendAudit(db, {
      eventType: "agent_revoked",
      actor: "user",
      subjectType: "agent",
      subjectId: id,
      at: now,
    });
  return a;
}

/** The live agent a token belongs to, or null. Looked up by hash, so no timing leak on content. */
export function authenticateAgent(db: Db, token: string, now = Date.now()): McpAgent | null {
  if (!TOKEN.test(token)) return null;
  const r = db
    .prepare("select * from mcp_agents where token_hash = ? and revoked_at is null")
    .get(sha256(token)) as Row | undefined;
  if (!r) return null;
  db.prepare("update mcp_agents set last_used_at = ? where id = ?").run(now, r.id);
  return toAgent(r);
}

export interface AgentProposal {
  type: string;
  payload: unknown;
  /** Chunk ids from search results (search_memory, get_document) that motivate the action. */
  citeChunkIds: string[];
  /** Words quoted from those chunks, one per citation (shown on the approval card). */
  quotes?: string[] | undefined;
}

export interface AgentReceipt {
  actionId: string;
  type: string;
  status: ActionRecord["status"];
  payloadHash: string;
  /** "you" or "a rule" never happens for agents (strict review), kept for shape. */
  approvedAt: number | null;
  result: unknown;
  error: string | null;
  /** Audit rows for this action: event, time and row hash, so the agent can hold Rocky to them. */
  audit: { seq: number; at: number; event: string; rowHash: string }[];
  /** What the user still has to do, in words. */
  next: string;
}

/**
 * One agent's proposal. Scope first (connector and action class), then citations must name
 * stored chunks the agent could have seen (not local-only), then the ActionService records it as
 * a draft with origin `agent:<id>`. Refusals are audited without the payload.
 */
export function agentPropose(
  deps: { db: Db; actions: ActionService; registry: ActionRegistry; now?: () => number },
  agent: McpAgent,
  p: AgentProposal,
): AgentReceipt {
  const { db } = deps;
  const refuse = (code: string, message: string, meta: Record<string, unknown> = {}) => {
    appendAudit(db, {
      eventType: "agent_proposal_refused",
      actor: "system",
      subjectType: "agent",
      subjectId: agent.id,
      meta: { type: p.type, code, ...meta },
      ...(deps.now ? { at: deps.now() } : {}),
    });
    return new GatewayError(code, message);
  };
  if (agent.revokedAt !== null) throw refuse("REVOKED", "This agent's token was revoked.");
  const def = deps.registry.get(p.type);
  if (!def) throw refuse("UNKNOWN_TYPE", `Rocky has no action ${p.type}.`);
  const connector = def.connectorId ?? null;
  if (!connector || !agent.connectors.includes(connector))
    throw refuse(
      "OUT_OF_SCOPE",
      `This agent may propose only for: ${agent.connectors.join(", ")}. ${p.type} belongs to ${connector ?? "no connector"}.`,
      { connector },
    );
  const cls = deps.actions.rules.classOf(p.type, p.payload);
  if (!agent.actionClasses.includes(cls))
    throw refuse(
      "OUT_OF_SCOPE",
      `This agent may propose only ${agent.actionClasses.join(", ")} actions; ${p.type} ${cls === "write" ? "writes" : `${cls}s`}.`,
      { actionClass: cls },
    );
  const ids = [...new Set(p.citeChunkIds)].slice(0, 20);
  if (ids.length === 0)
    throw refuse("NO_CITATION", "Cite at least one passage (a chunk id from search_memory).");
  const rows = db
    .prepare(
      `select c.id, c.document_id, c.text, c.anchor, d.title, d.local_only
       from chunks c join documents d on d.id = c.document_id
       where c.id in (${ids.map(() => "?").join(",")})`,
    )
    .all(...ids) as {
    id: string;
    document_id: string;
    text: string;
    anchor: string;
    title: string;
    local_only: number;
  }[];
  if (rows.length !== ids.length || rows.some((r) => r.local_only === 1))
    throw refuse(
      "NO_CITATION",
      "One of the cited passages doesn't exist or isn't shared with agents.",
    );
  const citations: Citation[] = rows.map((r, i) => ({
    chunkId: r.id,
    documentId: r.document_id,
    title: r.title,
    anchor: JSON.parse(r.anchor) as Citation["anchor"],
    // A quote the agent gave must be in the passage; otherwise the passage's opening words.
    quote:
      p.quotes?.[i] && r.text.includes(p.quotes[i] as string)
        ? (p.quotes[i] as string).slice(0, 300)
        : r.text.slice(0, 120),
  }));
  try {
    const a = deps.actions.propose({
      type: p.type,
      payload: p.payload,
      origin: `agent:${agent.id}`,
      citations,
    });
    return agentReceipt(deps, agent, a.id);
  } catch (err) {
    if (err instanceof ActionError) throw refuse(err.code, err.message);
    throw err;
  }
}

const NEXT: Record<ActionRecord["status"], string> = {
  draft: "Waiting for the user to review it in Rocky's Approvals. Nothing has run.",
  approved: "Approved by the user; it runs after the 10-second Undo window.",
  executing: "Running now.",
  executed: "Done.",
  failed: "It ran and failed; see error.",
  rejected: "The user (or one of their block rules) said no. Nothing ran.",
};

/** The receipt of one of this agent's own proposals; another agent's or the user's are refused. */
export function agentReceipt(
  deps: { db: Db; actions: ActionService },
  agent: McpAgent,
  actionId: string,
): AgentReceipt {
  let a: ActionRecord;
  try {
    a = deps.actions.get(actionId);
  } catch {
    throw new GatewayError("NOT_FOUND", `No proposal ${actionId} from this agent.`);
  }
  if (a.origin !== `agent:${agent.id}`)
    throw new GatewayError("NOT_FOUND", `No proposal ${actionId} from this agent.`);
  const audit = (
    deps.db
      .prepare(
        "select seq, at, event_type, row_hash from audit_log where subject_type = 'action' and subject_id = ? order by seq",
      )
      .all(a.id) as { seq: number; at: number; event_type: string; row_hash: string }[]
  ).map((r) => ({ seq: r.seq, at: r.at, event: r.event_type, rowHash: r.row_hash }));
  return {
    actionId: a.id,
    type: a.type,
    status: a.status,
    payloadHash: a.payloadHash,
    approvedAt: a.approvedAt,
    result: a.status === "executed" ? a.result : null,
    error: a.error,
    audit,
    next: NEXT[a.status],
  };
}

/** The connectors and action types an agent could propose, for its tool description. */
export function agentCapabilities(
  registry: ActionRegistry,
  agent: McpAgent,
): { type: string; title: string; connector: string }[] {
  return registry
    .types()
    .map((t) => registry.get(t))
    .filter((d) => d?.connectorId && agent.connectors.includes(d.connectorId))
    .map((d) => ({
      type: d?.type as string,
      title: d?.title as string,
      connector: d?.connectorId as string,
    }));
}

/** What an MCP server needs to offer one agent its two tools (packages/mcp AgentGateway). */
export function agentGateway(
  deps: { db: Db; actions: ActionService; registry: ActionRegistry },
  agent: McpAgent,
) {
  return {
    agent,
    capabilities: () => agentCapabilities(deps.registry, agent),
    propose: (p: AgentProposal) => agentPropose(deps, agent, p),
    receipt: (actionId: string) => agentReceipt(deps, agent, actionId),
  };
}

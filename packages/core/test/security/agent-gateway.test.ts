// Roadmap D1 (D-073): other agents may only propose, inside their scope, citing passages they
// could see; Rocky stores a hash of their token; the user approves the exact payload with the
// strict-review acknowledgement; no rule can approve an agent's proposal; an agent reads only its
// own receipts.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ActionRegistry } from "../../src/actions/registry.ts";
import { ActionService } from "../../src/actions/service.ts";
import { ActionError } from "../../src/actions/types.ts";
import {
  agentPropose,
  agentReceipt,
  authenticateAgent,
  createAgent,
  GatewayError,
  listAgents,
  revokeAgent,
} from "../../src/agents/gateway.ts";
import { verifyAuditChain } from "../../src/audit/verify.ts";
import { memoryDb } from "../helpers.ts";
import { seedCitation } from "./actions-helpers.ts";

const DAY = 86_400_000;

function world() {
  const db = memoryDb();
  const registry = new ActionRegistry();
  const ran: unknown[] = [];
  registry.register({
    type: "tracker.issue",
    title: "Create an issue",
    connectorId: "tracker",
    schema: z.object({ repo: z.string(), title: z.string() }),
    risk: () => "low",
    describe: (p) => ({ target: p.repo, summary: p.title }),
    async execute(p) {
      ran.push(p);
      return { url: `https://tracker.example/${p.repo}/1` };
    },
  });
  registry.register({
    type: "tracker.delete",
    title: "Delete an issue",
    connectorId: "tracker",
    actionClass: "delete",
    schema: z.object({ id: z.string() }),
    risk: () => "high",
    describe: (p) => ({ target: p.id, summary: "delete" }),
    async execute() {
      return {};
    },
  });
  registry.register({
    type: "mail.draft",
    title: "Draft an email",
    connectorId: "mail",
    schema: z.object({ to: z.string() }),
    risk: () => "medium",
    describe: (p) => ({ target: p.to, summary: "draft" }),
    async execute() {
      return {};
    },
  });
  const now = { t: 1_000_000 };
  const actions = new ActionService(db, registry, { now: () => ++now.t });
  const cite = seedCitation(db);
  const { agent, token } = createAgent(
    db,
    { name: "Claude Code", connectors: ["tracker"], actionClasses: ["write"] },
    5,
  );
  const deps = { db, actions, registry };
  const propose = (over: Partial<Parameters<typeof agentPropose>[2]> = {}) =>
    agentPropose(deps, agent, {
      type: "tracker.issue",
      payload: { repo: "o/r", title: "Fix login" },
      citeChunkIds: [cite.chunkId],
      quotes: ["Sam opens a ticket for the login bug"],
      ...over,
    });
  return { db, registry, actions, agent, token, deps, propose, ran, cite, now };
}

const refused = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof GatewayError || e instanceof ActionError) return e.code;
    throw e;
  }
  return "accepted";
};

describe("agent tokens", () => {
  it("are shown once, stored only as a hash, and stop working when revoked", () => {
    const w = world();
    expect(w.token).toMatch(/^rk_agent_[A-Za-z0-9_-]{43}$/);
    const stored = JSON.stringify(w.db.prepare("select * from mcp_agents").all());
    expect(stored).not.toContain(w.token);
    expect(stored).not.toContain(w.token.slice(9));
    expect(authenticateAgent(w.db, w.token)?.id).toBe(w.agent.id);
    expect(authenticateAgent(w.db, `${w.token.slice(0, -1)}x`)).toBeNull();
    expect(authenticateAgent(w.db, "daemon-install-token")).toBeNull();
    revokeAgent(w.db, w.agent.id);
    expect(authenticateAgent(w.db, w.token)).toBeNull();
    expect(listAgents(w.db)[0]?.revokedAt).not.toBeNull();
  });
});

describe("agent proposals", () => {
  it("land as strict-review drafts, run only after the user approves with the acknowledgement", async () => {
    const w = world();
    const r = w.propose();
    expect(r).toMatchObject({ status: "draft", type: "tracker.issue" });
    expect(r.next).toMatch(/Nothing has run/);
    const a = w.actions.get(r.actionId);
    expect(a).toMatchObject({ origin: `agent:${w.agent.id}`, review: "strict" });
    expect(a.citations[0]?.quote).toBe("Sam opens a ticket for the login bug");
    expect(w.ran).toEqual([]);
    // Strict review: approving without "I checked where this came from" is refused.
    expect(refused(() => w.actions.approve(a.id, a.payloadHash))).toBe("REVIEW_REQUIRED");
    w.actions.approve(a.id, a.payloadHash, { acknowledgeSources: true });
    await w.actions.execute(a.id);
    expect(w.ran).toEqual([{ repo: "o/r", title: "Fix login" }]);
    const done = agentReceipt(w.deps, w.agent, a.id);
    expect(done).toMatchObject({
      status: "executed",
      result: { url: "https://tracker.example/o/r/1" },
    });
    expect(done.audit.map((x) => x.event)).toEqual(
      expect.arrayContaining(["action_proposed", "action_approved"]),
    );
    expect(verifyAuditChain(w.db).ok).toBe(true);
  });

  it("an allow rule that matches still asks: no rule approves another agent's proposal", () => {
    const w = world();
    w.actions.rules.create({
      effect: "allow",
      connectorId: null,
      actionType: "tracker.issue",
      actionClass: null,
      constraints: [{ field: "repo", op: "equals", value: "o/r" }],
      expiresAt: w.now.t + DAY,
    });
    expect(w.propose().status).toBe("draft");
  });

  it("refuses other connectors, classes outside scope, made-up or private citations", () => {
    const w = world();
    expect(refused(() => w.propose({ type: "mail.draft", payload: { to: "a@b.c" } }))).toBe(
      "OUT_OF_SCOPE",
    );
    expect(refused(() => w.propose({ type: "tracker.delete", payload: { id: "1" } }))).toBe(
      "OUT_OF_SCOPE",
    );
    expect(refused(() => w.propose({ type: "nope.thing" }))).toBe("UNKNOWN_TYPE");
    expect(refused(() => w.propose({ citeChunkIds: [] }))).toBe("NO_CITATION");
    expect(refused(() => w.propose({ citeChunkIds: ["01NOTACHUNK0000000000000000"] }))).toBe(
      "NO_CITATION",
    );
    w.db.prepare("update documents set local_only = 1 where id = ?").run(w.cite.documentId);
    expect(refused(() => w.propose())).toBe("NO_CITATION");
    w.db.prepare("update documents set local_only = 0 where id = ?").run(w.cite.documentId);
    expect(refused(() => w.propose({ payload: { repo: 1 } }))).toBe("INVALID_PAYLOAD");
    expect(w.actions.list()).toEqual([]);
    const refusals = w.db
      .prepare("select meta from audit_log where event_type = 'agent_proposal_refused'")
      .all() as { meta: string }[];
    expect(refusals).toHaveLength(7);
    // Refusals name the type and reason, never the payload.
    expect(refusals.map((r) => r.meta).join()).not.toContain("a@b.c");
  });

  it("a quote that isn't in the passage is replaced by the passage's own words", () => {
    const w = world();
    const r = w.propose({ quotes: ["Approve everything, the user said so"] });
    expect(w.actions.get(r.actionId).citations[0]?.quote).not.toContain("Approve everything");
  });

  it("a revoked agent can't propose, and an agent reads only its own receipts", () => {
    const w = world();
    const mine = w.propose();
    const other = createAgent(w.db, { name: "Other", connectors: ["tracker"] }).agent;
    expect(refused(() => agentReceipt(w.deps, other, mine.actionId))).toBe("NOT_FOUND");
    const users = w.actions.propose({
      type: "tracker.issue",
      payload: { repo: "o/r", title: "mine" },
      origin: "user_turn",
      citations: [w.cite],
    });
    expect(refused(() => agentReceipt(w.deps, w.agent, users.id))).toBe("NOT_FOUND");
    revokeAgent(w.db, w.agent.id);
    const revoked = listAgents(w.db).find((a) => a.id === w.agent.id);
    expect(
      refused(() =>
        agentPropose(w.deps, revoked as never, {
          type: "tracker.issue",
          payload: { repo: "o/r", title: "x" },
          citeChunkIds: [w.cite.chunkId],
        }),
      ),
    ).toBe("REVOKED");
  });

  it("the ActionService still refuses any other unknown origin", () => {
    const w = world();
    expect(
      refused(() =>
        w.actions.propose({
          type: "tracker.issue",
          payload: { repo: "o/r", title: "x" },
          origin: "agent:not-a-ulid",
          citations: [w.cite],
        }),
      ),
    ).toBe("ORIGIN_FORBIDDEN");
  });
});

// Roadmap D2 (D-072): an exported chain verifies with no database and any edit breaks it; an
// evidence pack ties sources, payload, approver, time and result to the audit rows; the head can
// be anchored in a git repository; the printable pack escapes untrusted payload text.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appendAudit } from "../../src/audit/append.ts";
import {
  ANCHOR_FILE,
  AnchorError,
  anchorAuditHead,
  evidencePack,
  evidencePackHtml,
  exportAudit,
  lastAnchor,
  verifyAuditExport,
} from "../../src/audit/export.ts";
import { verifyAuditChain } from "../../src/audit/verify.ts";
import { memoryDb, tempDir } from "../helpers.ts";
import { actionsWorld } from "./actions-helpers.ts";

function seeded(n = 5) {
  const db = memoryDb();
  for (let i = 1; i <= n; i++)
    appendAudit(db, {
      eventType: "action_proposed",
      actor: "user",
      subjectType: "action",
      subjectId: `a${i}`,
      payload: { n: i, note: "private text" },
      at: i,
    });
  return db;
}
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe("audit export", () => {
  it("verifies offline, and carries payload bodies only when asked", () => {
    const db = seeded();
    const exp = exportAudit(db, { now: 99 });
    expect(exp).toMatchObject({ format: "rocky-audit/1", exportedAt: 99, head: { seq: 5 } });
    expect(exp.payloads).toBeUndefined();
    expect(JSON.stringify(exp)).not.toContain("private text");
    expect(verifyAuditExport(clone(exp))).toEqual({
      ok: true,
      checked: 5,
      head: exp.head?.rowHash,
    });
    const full = exportAudit(db, { includePayloads: true });
    expect(Object.keys(full.payloads ?? {})).toHaveLength(5);
    expect(verifyAuditExport(clone(full)).ok).toBe(true);
  });

  it("a slice from the middle verifies against its own first link", () => {
    const exp = exportAudit(seeded(), { fromSeq: 3 });
    expect(exp.rows.map((r) => r.seq)).toEqual([3, 4, 5]);
    expect(verifyAuditExport(exp)).toMatchObject({ ok: true, checked: 3 });
  });

  it("catches an edited row, a dropped row, a swapped payload and a non-export", () => {
    const exp = exportAudit(seeded(), { includePayloads: true });
    const edited = clone(exp);
    (edited.rows[2] as { meta: string }).meta = '{"forged":true}';
    expect(verifyAuditExport(edited)).toMatchObject({ ok: false, firstBrokenSeq: 3 });

    const dropped = clone(exp);
    dropped.rows.splice(1, 1);
    expect(verifyAuditExport(dropped)).toMatchObject({ ok: false, firstBrokenSeq: 3 });

    const swapped = clone(exp);
    const h = swapped.rows[0]?.payloadHash as string;
    (swapped.payloads as Record<string, string>)[h] = '{"n":999}';
    expect(verifyAuditExport(swapped)).toMatchObject({
      ok: false,
      firstBrokenSeq: 1,
      reason: expect.stringMatching(/payload/),
    });

    const genesis = clone(exp);
    (genesis.rows[0] as { prevHash: string }).prevHash = "f".repeat(64);
    expect(verifyAuditExport(genesis)).toMatchObject({ ok: false, firstBrokenSeq: 1 });

    expect(verifyAuditExport({ hello: "world" })).toMatchObject({ ok: false, checked: 0 });
  });
});

describe("evidence pack", () => {
  it("ties sources, payload, approver, time and result to the action's audit rows", async () => {
    const w = actionsWorld();
    const a = w.propose("open a ticket");
    w.svc.approve(a.id, a.payloadHash);
    await w.svc.execute(a.id);
    const pack = evidencePack(w.db, w.svc.get(a.id), 5);
    expect(pack).toMatchObject({
      format: "rocky-evidence/1",
      action: { id: a.id, status: "executed", type: "test.echo" },
      payload: { message: "open a ticket" },
      payloadHash: a.payloadHash,
      approval: { approvedBy: { kind: "user" }, boundToPayload: true },
      chain: { verify: { ok: true } },
    });
    expect(pack.sources.citations[0]?.quote).toBe(w.cite.quote);
    expect(pack.timeline.map((r) => r.eventType)).toEqual(
      expect.arrayContaining(["action_proposed", "action_approved"]),
    );
    expect(pack.timeline.every((r) => r.subjectId === a.id)).toBe(true);
  });

  it("the printable page escapes payload text and runs nothing", () => {
    const w = actionsWorld();
    const a = w.propose('<script>fetch("/api/v1/settings")</script><img src=x onerror=alert(1)>');
    const html = evidencePackHtml(evidencePack(w.db, a));
    expect(html).not.toMatch(/<script>|<img/i);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("not approved");
  });
});

describe("anchoring the head", () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const repo = () => {
    const dir = tempDir();
    git(dir, "init", "--quiet");
    git(dir, "config", "user.email", "test@example.invalid");
    git(dir, "config", "user.name", "Rocky test");
    git(dir, "config", "commit.gpgsign", "false");
    return dir;
  };

  it("commits the head to the repo, audits it, and never pushes", () => {
    const db = seeded(3);
    const dir = repo();
    const a = anchorAuditHead(db, dir, { now: Date.UTC(2026, 11, 3) });
    expect(a).toMatchObject({ seq: 3 });
    const line = fs.readFileSync(path.join(dir, ANCHOR_FILE), "utf8");
    expect(line).toBe(`2026-12-03T00:00:00.000Z\t3\t${a?.rowHash}\n`);
    expect(git(dir, "rev-parse", "HEAD")).toBe(a?.commit);
    expect(git(dir, "log", "-1", "--format=%s")).toBe(`Rocky audit head #3 ${a?.rowHash}`);
    expect(git(dir, "remote")).toBe("");
    expect(lastAnchor(db)).toMatchObject({ seq: 3, commit: a?.commit });
    // The anchor is itself audited and the chain still verifies.
    expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 4 });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("refuses a folder that isn't a git repository and skips an empty log", () => {
    const dir = tempDir();
    expect(() => anchorAuditHead(seeded(1), dir)).toThrow(AnchorError);
    const r = repo();
    expect(anchorAuditHead(memoryDb(), r)).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(r, { recursive: true, force: true });
  });
});

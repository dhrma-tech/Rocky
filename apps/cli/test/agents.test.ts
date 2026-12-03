// `rocky agents` (roadmap D1): add prints the token once with setup lines; list never shows it;
// revoke stops it.
import fs from "node:fs";
import { authenticateAgent, memorySecrets, openRuntime, type Runtime } from "@rocky/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../../packages/core/test/helpers.ts";
import { HW_HIGH } from "../../../packages/core/test/router-helpers.ts";
import { runAgents } from "../src/agents.ts";

let dir: string;
let rt: Runtime;
beforeEach(async () => {
  dir = tempDir();
  rt = await openRuntime({
    dataDir: dir,
    secrets: memorySecrets(),
    hardware: { ...HW_HIGH, platform: "win32", release: "x", cpu: "x", cores: 4 },
  });
});
afterEach(() => {
  rt.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const run = async (action: string, arg?: string, opts = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAgents(rt, action, arg, opts, {
    out: (s) => out.push(s),
    err: (s) => err.push(s),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

describe("rocky agents", () => {
  it("adds, lists without the token, and revokes", async () => {
    const added = await run("add", "Claude Code", { connectors: "github, notion", port: 7337 });
    expect(added.code).toBe(0);
    const token = /Token \(shown once, keep it private\): (\S+)/.exec(added.out)?.[1] as string;
    expect(authenticateAgent(rt.db, token)?.connectors).toEqual(["github", "notion"]);
    expect(added.out).toContain(
      `claude mcp add --transport http rocky-agent http://127.0.0.1:7337/agent/mcp --header "Authorization: Bearer ${token}"`,
    );
    const listed = await run("list");
    expect(listed.out).toMatch(
      /active +Claude Code {2}connectors: github,notion {2}classes: write/,
    );
    expect(listed.out).not.toContain(token);
    const id = listed.out.split(/\s+/)[0] as string;
    expect((await run("revoke", id)).code).toBe(0);
    expect(authenticateAgent(rt.db, token)).toBeNull();
  });

  it("needs connectors to add, and refuses an unknown class", async () => {
    expect((await run("add", "x")).code).toBe(2);
    await expect(run("add", "x", { connectors: "github", classes: "launch" })).rejects.toThrow();
  });
});

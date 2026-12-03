import {
  createAgent,
  listAgents,
  openRuntime,
  type Runtime,
  resolveDataDir,
  revokeAgent,
} from "@rocky/core";

/**
 * `rocky agents add | list | revoke` (roadmap D1, D-073): other agents that may propose actions
 * into the approval queue through MCP. The token prints once; Rocky keeps only its hash.
 */
export async function runAgents(
  rt: Runtime,
  action: string,
  arg: string | undefined,
  opts: { connectors?: string; classes?: string; port?: number },
  io: { out: (s: string) => void; err: (s: string) => void },
): Promise<number> {
  if (action === "list") {
    const all = listAgents(rt.db);
    if (!all.length) io.out("No agents yet. Add one: rocky agents add <name> --connectors github");
    for (const a of all)
      io.out(
        `${a.id}  ${a.revokedAt ? "revoked" : "active "}  ${a.name}  connectors: ${a.connectors.join(",")}  classes: ${a.actionClasses.join(",")}${a.lastUsedAt ? `  last used ${new Date(a.lastUsedAt).toISOString()}` : ""}`,
      );
    return 0;
  }
  if (action === "add") {
    if (!arg || !opts.connectors) {
      io.err("Usage: rocky agents add <name> --connectors github,notion [--classes write]");
      return 2;
    }
    const split = (s: string) =>
      s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    const { agent, token } = createAgent(rt.db, {
      name: arg,
      connectors: split(opts.connectors),
      ...(opts.classes
        ? { actionClasses: split(opts.classes) as ("write" | "send" | "spend" | "delete")[] }
        : {}),
    });
    const port = opts.port ?? rt.config.daemon.port;
    io.out(
      `Agent ${agent.name} (${agent.id}) may propose ${agent.actionClasses.join(", ")} actions for ${agent.connectors.join(", ")}.`,
    );
    io.out(`Token (shown once, keep it private): ${token}`);
    io.out("");
    io.out("Claude Code, over HTTP (needs the running daemon):");
    io.out(
      `  claude mcp add --transport http rocky-agent http://127.0.0.1:${port}/agent/mcp --header "Authorization: Bearer ${token}"`,
    );
    io.out("Any MCP client over stdio:");
    io.out(`  ROCKY_AGENT_TOKEN=${token} rocky mcp`);
    io.out("Every proposal waits in Approvals until you approve its exact payload.");
    return 0;
  }
  if (action === "revoke") {
    if (!arg) {
      io.err("Usage: rocky agents revoke <id>");
      return 2;
    }
    const a = revokeAgent(rt.db, arg);
    io.out(`Revoked ${a.name}. Its token no longer works; its proposals stay in the queue.`);
    return 0;
  }
  io.err(`Unknown agents command "${action}": add | list | revoke`);
  return 2;
}

export async function agentsCommand(
  action: string,
  arg: string | undefined,
  opts: { dataDir?: string | undefined; connectors?: string; classes?: string },
): Promise<number> {
  const { dir } = resolveDataDir({ flag: opts.dataDir });
  const rt = await openRuntime({ dataDir: dir });
  try {
    return await runAgents(rt, action, arg, opts, {
      out: (s) => console.log(s),
      err: (s) => console.error(s),
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    rt.close();
  }
}

import fs from "node:fs";
import path from "node:path";
import {
  anchorAuditHead,
  evidencePack,
  evidencePackHtml,
  exportAudit,
  openRuntime,
  type Runtime,
  resolveDataDir,
  verifyAuditExport,
} from "@rocky/core";
import { resolveId } from "./actions.ts";

/**
 * `rocky audit export | verify --file | evidence | anchor` (roadmap D2, D-072). Exports and
 * evidence packs are files the user keeps or hands on; `verify --file` checks an export with no
 * database; `anchor` commits the chain head into a git repository the user owns (never pushed).
 */

export interface AuditIo {
  out: (s: string) => void;
  err: (s: string) => void;
}
const stdio: AuditIo = { out: (s) => console.log(s), err: (s) => console.error(s) };

const write = (file: string | undefined, text: string, io: AuditIo) => {
  if (!file) return io.out(text);
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, text);
  io.err(`wrote ${file}`);
};

export async function runAudit(
  rt: Runtime,
  action: string,
  arg: string | undefined,
  opts: { out?: string; payloads?: boolean; from?: string; html?: boolean; repo?: string },
  io: AuditIo = stdio,
): Promise<number> {
  if (action === "export") {
    const exp = exportAudit(rt.db, {
      includePayloads: Boolean(opts.payloads),
      ...(opts.from ? { fromSeq: Number(opts.from) } : {}),
    });
    write(opts.out, JSON.stringify(exp, null, 2), io);
    io.err(
      `${exp.rows.length} entries${exp.head ? `, head #${exp.head.seq} ${exp.head.rowHash}` : ""}.`,
    );
    return 0;
  }
  if (action === "evidence") {
    if (!arg) {
      io.err("Give the action id: rocky audit evidence <id> [--html] [--out file]");
      return 2;
    }
    const pack = evidencePack(rt.db, resolveId(rt, arg));
    write(opts.out, opts.html ? evidencePackHtml(pack) : JSON.stringify(pack, null, 2), io);
    return pack.chain.verify.ok ? 0 : 1;
  }
  if (action === "anchor") {
    const repo = opts.repo ?? rt.config.audit.anchorRepo;
    if (!repo) {
      io.err("Give a git repository: rocky audit anchor --repo <dir> (or set audit.anchorRepo).");
      return 2;
    }
    const a = anchorAuditHead(rt.db, repo);
    if (!a) {
      io.out("The audit log is empty; nothing to anchor.");
      return 0;
    }
    io.out(
      `Anchored head #${a.seq} ${a.rowHash} in ${repo} (commit ${a.commit.slice(0, 12)}). Push that repository to make the anchor public.`,
    );
    return 0;
  }
  io.err(`Unknown audit command "${action}": export | evidence | anchor | verify`);
  return 2;
}

export async function auditCommand(
  action: string,
  arg: string | undefined,
  opts: {
    dataDir?: string | undefined;
    out?: string;
    payloads?: boolean;
    from?: string;
    html?: boolean;
    repo?: string;
  },
): Promise<number> {
  const { dir } = resolveDataDir({ flag: opts.dataDir });
  const rt = await openRuntime({ dataDir: dir });
  try {
    return await runAudit(rt, action, arg, opts);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    rt.close();
  }
}

/** `rocky audit verify --file export.json`: no database, no Rocky install needed beyond this. */
export function verifyExportFile(file: string, json: boolean, io: AuditIo = stdio): number {
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    io.err(`Can't read ${file}: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const r = verifyAuditExport(data);
  if (json) io.out(JSON.stringify(r));
  else if (r.ok)
    io.out(`Export intact: ${r.checked} entries verified. Head ${r.head ?? "(empty)"}.`);
  else
    io.out(
      `Export BROKEN at entry ${r.firstBrokenSeq ?? "?"}: ${r.reason}. ${r.checked} entries before it verified.`,
    );
  return r.ok ? 0 : 1;
}

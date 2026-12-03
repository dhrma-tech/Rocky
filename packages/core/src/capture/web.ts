import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { type WebSnapshot, WebSnapshotSchema } from "@rocky/contracts";
import { ulid } from "ulid";
import { z } from "zod";
import { appendAudit } from "../audit/append.ts";
import { recordEvent } from "../events/log.ts";
import { EMBED_JOB } from "../ingest/embed-job.ts";
import { htmlToBlocks } from "../ingest/parsers/html.ts";
import { upsertDocument } from "../ingest/upsert.ts";
import type { Job } from "../jobs/queue.ts";
import { enqueue } from "../jobs/queue.ts";
import { putBlob, sha256 } from "../store/blobs.ts";
import type { Db } from "../store/db.ts";
import { checkUrl, type Resolve, WebGuardError } from "./web-guard.ts";
import type { WorkerRequest, WorkerResult } from "./web-worker.ts";

/**
 * Read-only web capture (roadmap A11, D-069), the parent side. The browser runs in a separate,
 * one-shot process (`web-worker.ts`); this side checks the address first, kills the worker if
 * it overruns, validates what comes back, and stores it: the readable text as a document (so it
 * is chunked, flagged, wrapped as untrusted and cited like any source), the HTML and a
 * screenshot as blobs, and a `web_snapshots` row with the hashes. The HTML is never served.
 */

export const WEB_CAPTURE_JOB = "web_capture";
/** Pseudo connector id for saved pages, like `local-files` for files. */
export const WEB_CONNECTOR = "web";

const WORKER_ENTRY = fileURLToPath(new URL("./web-worker.ts", import.meta.url));
const DEFAULT_TIMEOUT_MS = 45_000;
/** Kill the process this long after its own deadline. */
const KILL_GRACE_MS = 15_000;
const MAX_TEXT_CHARS = 2_000_000;

/** What the worker may see of our environment: enough to find a browser, nothing else. */
const ENV_KEYS = [
  "PATH",
  "Path",
  "SystemRoot",
  "SYSTEMROOT",
  "windir",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "PROGRAMFILES",
  "PLAYWRIGHT_BROWSERS_PATH",
  "DISPLAY",
  "XDG_RUNTIME_DIR",
  "LANG",
];

const WorkerResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    finalUrl: z.string().max(4096),
    title: z.string().max(2000),
    html: z.string(),
    readable: z
      .object({
        title: z.string().max(2000).nullable(),
        content: z.string().nullable(),
        byline: z.string().max(500).nullable(),
        siteName: z.string().max(500).nullable(),
        lang: z.string().max(40).nullable(),
      })
      .nullable(),
    screenshot: z.instanceof(Uint8Array),
    browser: z.string().max(200),
    signInWall: z.boolean(),
    blockedRequests: z.number().int().nonnegative(),
    steps: z.array(z.object({ at: z.number(), line: z.string().max(300) })).max(50),
  }),
  z.object({
    ok: z.literal(false),
    code: z.enum([
      "NO_BROWSER",
      "ADDRESS_REFUSED",
      "NAV_FAILED",
      "TIMEOUT",
      "TOO_LARGE",
      "CRASHED",
    ]),
    message: z.string().max(500),
  }),
]);

export class WebCaptureError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type RunWorker = (req: WorkerRequest) => Promise<WorkerResult>;

/** Forks one worker for one capture. */
export const forkWebWorker: RunWorker = (req) =>
  new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {};
    for (const k of ENV_KEYS) if (process.env[k] !== undefined) env[k] = process.env[k];
    const child = fork(WORKER_ENTRY, [], {
      env,
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let stderr = "";
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 2000) stderr += d.toString();
    });
    let done = false;
    const finish = (r: WorkerResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child.exitCode === null) child.kill();
      resolve(r);
    };
    const timer = setTimeout(
      () => finish({ ok: false, code: "TIMEOUT", message: "The page took too long to load." }),
      req.timeoutMs + KILL_GRACE_MS,
    );
    child.once("message", (m) => {
      const parsed = WorkerResultSchema.safeParse(m);
      finish(
        parsed.success
          ? (parsed.data as WorkerResult)
          : { ok: false, code: "CRASHED", message: "The browser sent back something unexpected." },
      );
    });
    child.once("exit", (code) =>
      finish({
        ok: false,
        code: "CRASHED",
        message: `The browser closed unexpectedly (exit ${code})${stderr ? `: ${stderr.split("\n")[0]?.slice(0, 200)}` : ""}.`,
      }),
    );
    child.send(req);
  });

export interface CaptureDeps {
  db: Db;
  blobsDir: string;
  blockedHosts: () => readonly string[];
  runWorker?: RunWorker;
  /** Test seam: DNS for the address check before the browser starts. */
  resolve?: Resolve;
  now?: () => number;
  /** Test seam: lets tests capture pages served from 127.0.0.1. */
  unsafeAllowPrivateForTests?: boolean;
}

/** Throws WebCaptureError with a plain message; the address check runs before any browser. */
export async function captureWebPage(
  deps: CaptureDeps,
  url: string,
  opts: { jobId?: string; timeoutMs?: number; onStep?: (line: string) => void } = {},
): Promise<WebSnapshot> {
  const blockedHosts = [...deps.blockedHosts()];
  try {
    await checkUrl(url, {
      blockedHosts,
      ...(deps.resolve ? { resolve: deps.resolve } : {}),
      ...(deps.unsafeAllowPrivateForTests ? { allowPrivate: true } : {}),
    });
  } catch (err) {
    if (err instanceof WebGuardError) throw new WebCaptureError(err.code, err.message);
    throw err;
  }
  opts.onStep?.(`Opening ${hostOf(url)}`);
  const res = await (deps.runWorker ?? forkWebWorker)({
    url,
    blockedHosts,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...(deps.unsafeAllowPrivateForTests ? { unsafeAllowPrivateForTests: true } : {}),
  });
  if (!res.ok) throw new WebCaptureError(`WEB_${res.code}`, res.message);
  opts.onStep?.("Reading the page");
  return saveSnapshot(deps, url, res, opts.jobId);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function saveSnapshot(
  deps: CaptureDeps,
  requestedUrl: string,
  res: Extract<WorkerResult, { ok: true }>,
  jobId?: string,
): WebSnapshot {
  const now = deps.now?.() ?? Date.now();
  // The readable part when Readability found one, the whole page otherwise.
  let b = htmlToBlocks(res.readable?.content ?? res.html);
  if (!b.text.trim() && res.readable?.content) b = htmlToBlocks(res.html);
  const text = b.text.slice(0, MAX_TEXT_CHARS);
  if (!text.trim())
    throw new WebCaptureError("WEB_NO_TEXT", "The page has no text Rocky can keep.");
  const host = hostOf(res.finalUrl);
  const title = (res.readable?.title || res.title || host).trim().slice(0, 300);
  const textSha256 = sha256(text);
  const htmlBytes = new TextEncoder().encode(res.html);
  const htmlBlob = putBlob(deps.blobsDir, htmlBytes);
  const shotBlob = putBlob(deps.blobsDir, res.screenshot);
  const blocks = b.blocks.filter((x) => x.end <= text.length);
  const doc = upsertDocument(deps.db, {
    parsed: {
      title,
      sourceType: "web",
      text,
      units: [{ anchor: { kind: "text" }, start: 0, end: text.length, blocks }],
      meta: {
        web: {
          url: res.finalUrl,
          capturedAt: now,
          ...(res.readable?.byline ? { byline: res.readable.byline } : {}),
          ...(res.readable?.siteName ? { siteName: res.readable.siteName } : {}),
          ...(res.readable?.lang ? { lang: res.readable.lang } : {}),
        },
      },
    },
    connectorId: WEB_CONNECTOR,
    // One document per distinct text of a page: a changed page is a new snapshot, and answers
    // that cited the old one keep their source.
    externalId: `${res.finalUrl}#${textSha256.slice(0, 16)}`,
    uri: res.finalUrl,
    mime: "text/html",
    createdAt: now,
    updatedAt: now,
    now,
  });
  if (doc.status !== "unchanged")
    enqueue(deps.db, EMBED_JOB, { documentId: doc.documentId }, { priority: 1 });
  const id = ulid(now);
  const words = text.split(/\s+/).filter(Boolean).length;
  const steps = [...res.steps, { at: now, line: `Kept ${words} words as a source` }];
  deps.db
    .prepare(
      `insert into web_snapshots (id, document_id, requested_url, final_url, host, title, captured_at,
         text_sha256, html_blob, shot_blob, words, browser, sign_in_wall, blocked_requests, steps, job_id)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      doc.documentId,
      requestedUrl,
      res.finalUrl,
      host.toLowerCase(),
      title,
      now,
      textSha256,
      htmlBlob,
      shotBlob,
      words,
      res.browser,
      res.signInWall ? 1 : 0,
      res.blockedRequests,
      JSON.stringify(steps),
      jobId ?? null,
    );
  appendAudit(deps.db, {
    eventType: "web_captured",
    actor: "user",
    subjectType: "document",
    subjectId: doc.documentId,
    meta: {
      snapshotId: id,
      host: host.toLowerCase(),
      textSha256,
      htmlSha256: htmlBlob,
      shotSha256: shotBlob,
      blockedRequests: res.blockedRequests,
    },
    at: now,
  });
  const snap = getWebSnapshot(deps.db, id);
  if (!snap) throw new Error("snapshot vanished");
  return snap;
}

interface SnapshotRow {
  id: string;
  document_id: string;
  requested_url: string;
  final_url: string;
  title: string;
  captured_at: number;
  text_sha256: string;
  html_blob: string;
  shot_blob: string;
  words: number;
  browser: string;
  sign_in_wall: number;
  blocked_requests: number;
  steps: string;
}

const toSnapshot = (r: SnapshotRow): WebSnapshot =>
  WebSnapshotSchema.parse({
    id: r.id,
    documentId: r.document_id,
    requestedUrl: r.requested_url,
    finalUrl: r.final_url,
    title: r.title,
    capturedAt: r.captured_at,
    textSha256: r.text_sha256,
    htmlSha256: r.html_blob,
    shotSha256: r.shot_blob,
    words: r.words,
    browser: r.browser,
    signInWall: r.sign_in_wall === 1,
    blockedRequests: r.blocked_requests,
    steps: JSON.parse(r.steps),
  });

export function getWebSnapshot(db: Db, id: string): WebSnapshot | null {
  const r = db.prepare("select * from web_snapshots where id = ?").get(id) as
    | SnapshotRow
    | undefined;
  return r ? toSnapshot(r) : null;
}

/** Newest first. With `host`, only that site's snapshots (the viewer's snapshot strip). */
export function listWebSnapshots(
  db: Db,
  opts: { host?: string; documentId?: string; limit?: number } = {},
): WebSnapshot[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.host) {
    where.push("host = ?");
    args.push(opts.host.toLowerCase());
  }
  if (opts.documentId) {
    where.push("document_id = ?");
    args.push(opts.documentId);
  }
  const rows = db
    .prepare(
      `select * from web_snapshots ${where.length ? `where ${where.join(" and ")}` : ""}
       order by captured_at desc, id desc limit ?`,
    )
    .all(...args, Math.min(opts.limit ?? 50, 200)) as SnapshotRow[];
  return rows.map(toSnapshot);
}

/**
 * The job: one capture, shown as a browsing run in the event stream ("Browsing example.com"),
 * ending with a receipt that says what didn't happen.
 */
export function webCaptureJobHandler(deps: CaptureDeps): (job: Job) => Promise<void> {
  return async (job) => {
    const { url } = z.object({ url: z.string() }).parse(job.payload);
    const host = hostOf(url);
    const status = (line: string) =>
      recordEvent(deps.db, {
        kind: "status",
        runId: job.id,
        state: "browsing",
        runKind: "job",
        title: `Saving ${host}`,
        line,
      });
    const snap = await captureWebPage(deps, url, { jobId: job.id, onStep: status });
    recordEvent(deps.db, {
      kind: "receipt",
      runId: job.id,
      tool: "web",
      verb: "saved",
      count: 1,
      unit: "snapshot",
      notDone: "no sign-in, nothing submitted",
      subject: { type: "web_snapshot", id: snap.id },
    });
  };
}

export { WebGuardError };

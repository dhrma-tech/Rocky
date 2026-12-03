import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import {
  ActionStatusSchema,
  type Anchor,
  AnchorSchema,
  ApproveRequestSchema,
  type AskEvent,
  AskRequestSchema,
  type AuditRow,
  type Citation,
  EditRequestSchema,
  ProposeRequestSchema,
  type RuleCreate,
  RuleCreateSchema,
  ScopeSchema,
  SettingsUpdateSchema,
} from "@rocky/contracts";
import {
  AgentCreateSchema,
  APPROVAL_HOLD_MS,
  addWatchedFolder,
  agentGateway,
  auditHead,
  authenticateAgent,
  blobPath,
  type ChannelHost,
  createAgent,
  createConversation,
  deleteConversation,
  deleteData,
  deleteDocument,
  evidencePack,
  evidencePackHtml,
  exportAudit,
  getConversation,
  ingestPath,
  lastAnchor,
  listAgents,
  listConversations,
  listWatchedFolders,
  loadPolicy,
  localVerifiedAsk,
  meetingSegments,
  type Resolve,
  type Runtime,
  redact,
  removeWatchedFolder,
  revokeAgent,
  runDoctor,
  SECRET_NAMES,
  type SecretName,
  saveAppConfig,
  storageStatus,
  verifyAuditChain,
} from "@rocky/core";
import { createRockyMcpHttpHandler } from "@rocky/mcp";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { runAsk } from "./ask-run.ts";
import { registerAssistantRoutes } from "./assistant-routes.ts";
import { type Auth, SESSION_COOKIE } from "./auth.ts";
import { registerCaptureRoutes } from "./capture-routes.ts";
import { registerChannelRoutes } from "./channel-routes.ts";
import { registerConnectorRoutes } from "./connectors.ts";
import { registerDeviceRoutes, registerPairRoute } from "./device-routes.ts";
import { registerEventRoutes } from "./event-routes.ts";
import { registerFileRoutes } from "./file-routes.ts";
import { registerImportRoutes } from "./imports.ts";
import { registerMemoryRoutes } from "./memory-routes.ts";
import { registerModelRoutes } from "./model-routes.ts";
import { registerNotebookRoutes } from "./notebook-routes.ts";
import { registerNotificationRoutes } from "./notification-routes.ts";
import { registerOnboardingRoutes } from "./onboarding-routes.ts";
import { registerProjectRoutes } from "./project-routes.ts";
import { registerSampleRoutes } from "./sample-routes.ts";
import { registerWebRoutes } from "./web-routes.ts";

export const VERSION = "0.0.0";

/** Errors carry a stable code (router errors) and a redacted message; nothing else leaks. */
export function errorBody(err: unknown): { error: string; code: string } {
  const code =
    typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
      ? err.code
      : "INTERNAL";
  return { error: redact(err instanceof Error ? err.message : String(err)), code };
}

/** HTTP status per error code; router policy errors are 409 (a decision, not a fault). */
const STATUS: Record<string, 400 | 403 | 404 | 409> = {
  BAD_REQUEST: 400,
  INVALID_PAYLOAD: 400,
  UNKNOWN_TYPE: 400,
  NO_CITATION: 400,
  NOT_CONFIGURED: 400,
  EMPTY: 400,
  NO_ACTION_TYPES: 400,
  UNSAFE_RECIPIENT: 400,
  ORIGIN_FORBIDDEN: 403,
  TYPE_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  ILLEGAL_TRANSITION: 409,
  HASH_MISMATCH: 409,
  REVIEW_REQUIRED: 409,
  INVALID_RULE: 400,
  BAD_PATH: 400,
  CONFLICT: 409,
  UNSUPPORTED_QUOTE: 409,
  // An outbound preview that expired, was used, or no longer matches the sources (D-068).
  CONSENT_INVALID: 409,
};

const POLICY_CODES = new Set([
  "EGRESS_BLOCKED",
  "CLOUD_NEEDS_CONSENT",
  "BUDGET_EXCEEDED",
  "UNKNOWN_PRICE",
  "TASK_NEEDS_API",
  "TASK_NEEDS_CLOUD",
  "MISSING_API_KEY",
]);

const IngestBody = z.object({ path: z.string().min(1) }).strict();
const WatchBody = z.object({ path: z.string().min(1), recursive: z.boolean().optional() }).strict();
const SecretBody = z.object({ value: z.string().min(1).max(4096) }).strict();
const DeletionBody = z
  .object({
    target: z.union([
      z.object({ documentIds: z.array(z.string()).min(1).max(10_000) }).strict(),
      z.object({ connectorId: z.string().min(1) }).strict(),
      z.object({ notebookId: z.string().min(1), withSources: z.boolean().optional() }).strict(),
      z.object({ meetingId: z.string().min(1) }).strict(),
      z.object({ everything: z.literal(true) }).strict(),
    ]),
    /** Typed by the user in the confirm dialog; required for every deletion. */
    confirm: z.literal("DELETE"),
  })
  .strict();
/** The daemon token is internal; the API can only write provider keys. */
/** Provider keys only; connector secrets go through /connectors/:id/secrets (scoped). */
const WRITABLE_SECRETS: readonly SecretName[] = SECRET_NAMES.filter(
  (n) => n !== "daemon-token" && n !== "db-key",
);

interface DocRow {
  id: string;
  title: string;
  source_type: string;
  uri: string | null;
  mime: string | null;
  blob_hash: string | null;
  created_at: number | null;
  updated_at: number | null;
  local_only: number;
}

export interface AppDeps {
  rt: Runtime;
  auth: Auth;
  /** Called after an ingest so the background runner picks up embedding jobs at once. */
  poke?: () => void;
  /** Built web UI to serve at `/` (Phase 1 web shell). */
  webDir?: string;
  /** Restarts folder watching after the folder list changes. */
  rewatch?: () => Promise<void>;
  /** "Delete everything": the daemon stops, removes all data, and exits (index.ts). */
  deleteEverything?: () => Promise<void>;
  /** Phone channels (ntfy): the channel host process, or an in-process one in tests. */
  channels?: ChannelHost;
  /** Test seam: DNS for the web capture address check (roadmap A11). */
  webResolve?: Resolve;
}

/** Deny with an optional note for Rocky (UI spec 17). */
const DenyBody = z.object({ note: z.string().max(500).optional() });
const AskBody = AskRequestSchema.extend({ conversationId: z.string().max(40).optional() });
const ConversationBody = z.object({ scope: ScopeSchema.optional() }).strict();

export function createApp({
  rt,
  auth,
  poke,
  webDir,
  rewatch,
  deleteEverything,
  channels,
  webResolve,
}: AppDeps): Hono {
  const app = new Hono();
  app.use("*", auth.hostGuard());

  app.get("/api/v1/health", (c) => c.json({ ok: true, version: VERSION }));

  // One-time bootstrap: `rocky open` mints a code with the token; the browser trades it for a cookie.
  app.get("/auth/bootstrap", (c) => {
    // Bootstrap links come from `rocky open` on this computer; a phone pairs instead.
    if (auth.isRemote(c)) return c.text("Pair this phone from Settings › Devices instead.", 403);
    const session = auth.redeemCode(c.req.query("code") ?? "");
    if (!session)
      return c.text("This sign-in link is invalid or expired. Run `rocky open` again.", 401);
    setCookie(c, SESSION_COOKIE, session, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
    });
    return c.redirect("/");
  });

  registerPairRoute(app, { rt, auth });

  // Roadmap D1 (D-073): MCP for other agents. A per-agent token (not the install token) adds
  // propose_action and get_receipt to the read-only tools, scoped to the agent's connectors and
  // action classes. Not from a phone, and not from a browser (an agent sends no Origin).
  app.all("/agent/mcp", async (c) => {
    if (auth.isRemote(c))
      return c.json({ error: "only on the computer Rocky runs on", code: "LOCAL_ONLY" }, 403);
    if (c.req.header("origin"))
      return c.json({ error: "not for browsers", code: "FORBIDDEN" }, 403);
    const m = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "");
    const agent = m?.[1] ? authenticateAgent(rt.db, m[1]) : null;
    if (!agent)
      return c.json({ error: "unknown or revoked agent token", code: "UNAUTHORIZED" }, 401);
    return createRockyMcpHttpHandler({
      db: rt.db,
      embedder: rt.embedder,
      config: () => rt.config,
      version: VERSION,
      ask: localVerifiedAsk(rt),
      agent: agentGateway({ db: rt.db, actions: rt.actions, registry: rt.registry }, agent),
    }).fetch(c.req.raw) as Promise<Response>;
  });

  const api = new Hono();
  api.use("*", auth.apiGuard());

  api.onError((err, c) => {
    const body = errorBody(err);
    return c.json(body, STATUS[body.code] ?? (POLICY_CODES.has(body.code) ? 409 : 500));
  });

  const body = async <T>(c: { req: { json(): Promise<unknown> } }, schema: z.ZodType<T>) => {
    const r = schema.safeParse(await c.req.json().catch(() => null));
    if (!r.success)
      throw Object.assign(new Error(z.prettifyError(r.error)), { code: "BAD_REQUEST" });
    return r.data;
  };

  // --- Actions (approval queue) ---
  api.get("/actions", (c) => {
    const status = c.req.query("status");
    const parsed = status ? ActionStatusSchema.safeParse(status) : null;
    if (parsed && !parsed.success)
      return c.json({ error: "unknown status", code: "BAD_REQUEST" }, 400);
    return c.json({ actions: rt.actions.list(parsed?.data) });
  });
  api.get("/actions/:id", (c) => c.json(rt.actions.get(c.req.param("id"))));
  // The user proposes an action (e.g. "Create GitHub issue" on an answer). It still needs citations
  // and lands as a draft; only approval with the payload hash lets it run.
  api.post("/actions", async (c) => {
    const { type, payload, citations } = await body(c, ProposeRequestSchema);
    return c.json(
      rt.actions.propose({
        type,
        payload,
        origin: "user_turn",
        citations: citations as Citation[],
        allowedTypes: [type],
      }),
      201,
    );
  });
  api.patch("/actions/:id", async (c) => {
    const { payload } = await body(c, EditRequestSchema);
    return c.json(rt.actions.edit(c.req.param("id"), payload));
  });
  // The UI sends the hash of the payload it displayed; approval binds to exactly that payload.
  api.post("/actions/:id/approve", async (c) => {
    const { payloadHash, acknowledgeSources, holdMs } = await body(c, ApproveRequestSchema);
    return c.json(
      rt.actions.approve(c.req.param("id"), payloadHash, {
        acknowledgeSources: acknowledgeSources === true,
        // The daemon runs it after the Undo window; "Approve now" sends 0.
        holdMs: holdMs ?? APPROVAL_HOLD_MS,
      }),
    );
  });

  // --- Rules and grants (roadmap A4) ---
  api.get("/rules", (c) => c.json({ rules: rt.actions.rules.list() }));
  api.post("/rules/preview", async (c) =>
    c.json(rt.actions.rules.preview((await c.req.json().catch(() => null)) as RuleCreate)),
  );
  api.post("/rules", async (c) => {
    const input = await body(c, RuleCreateSchema);
    return c.json(rt.actions.rules.create(input), 201);
  });
  api.post("/rules/:id/revoke", (c) => c.json(rt.actions.rules.revoke(c.req.param("id"))));
  api.post("/actions/:id/reject", async (c) => {
    const b = DenyBody.safeParse(await c.req.json().catch(() => ({})));
    return c.json(rt.actions.reject(c.req.param("id"), b.success ? b.data.note : undefined));
  });
  api.post("/actions/:id/revoke", (c) => c.json(rt.actions.revoke(c.req.param("id"))));
  api.post("/actions/:id/clone", (c) => c.json(rt.actions.clone(c.req.param("id"))));
  api.post("/actions/:id/execute", async (c) =>
    c.json(await rt.actions.execute(c.req.param("id"))),
  );

  // --- Audit log (read-only; there is no write or delete route) ---
  api.get("/audit", (c) => {
    const cursor = Number(c.req.query("cursor") ?? Number.MAX_SAFE_INTEGER);
    const type = c.req.query("type");
    const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
    const rows = rt.db
      .prepare(
        `select a.seq, a.at, a.event_type, a.actor, a.subject_type, a.subject_id, a.payload_hash, a.meta, p.body
         from audit_log a left join audit_payloads p on p.payload_hash = a.payload_hash
         where a.seq < ? ${type ? "and a.event_type = ?" : ""} order by a.seq desc limit ?`,
      )
      .all(...(type ? [cursor, type, limit] : [cursor, limit])) as {
      seq: number;
      at: number;
      event_type: string;
      actor: AuditRow["actor"];
      subject_type: string | null;
      subject_id: string | null;
      payload_hash: string | null;
      meta: string;
      body: string | null;
    }[];
    const entries: AuditRow[] = rows.map((r) => ({
      seq: r.seq,
      at: r.at,
      eventType: r.event_type,
      actor: r.actor,
      subjectType: r.subject_type,
      subjectId: r.subject_id,
      payloadHash: r.payload_hash,
      payload: r.body === null ? null : (JSON.parse(r.body) as unknown),
      meta: JSON.parse(r.meta) as Record<string, unknown>,
    }));
    const last = entries[entries.length - 1];
    return c.json({ entries, nextCursor: entries.length === limit && last ? last.seq : null });
  });
  api.post("/audit/verify", (c) => c.json(verifyAuditChain(rt.db)));
  // Agents that may propose through MCP (roadmap D1). The token is in the create response only.
  api.get("/agents", auth.localOnly(), (c) => c.json({ agents: listAgents(rt.db) }));
  api.post("/agents", auth.localOnly(), async (c) => {
    const created = createAgent(rt.db, await body(c, AgentCreateSchema));
    return c.json(created, 201);
  });
  api.post("/agents/:id/revoke", auth.localOnly(), (c) =>
    c.json(revokeAgent(rt.db, c.req.param("id"))),
  );
  // Roadmap D2 (D-072): the whole chain as a file anyone can check with `rocky audit verify --file`.
  api.get("/audit/export", (c) => {
    const exp = exportAudit(rt.db, { includePayloads: c.req.query("payloads") === "1" });
    return c.body(JSON.stringify(exp, null, 2), 200, {
      "content-type": "application/json",
      "content-disposition": `attachment; filename="rocky-audit-${new Date(exp.exportedAt).toISOString().slice(0, 10)}.json"`,
    });
  });
  api.get("/audit/anchor", (c) =>
    c.json({ repo: rt.config.audit.anchorRepo, last: lastAnchor(rt.db), head: auditHead(rt.db) }),
  );
  // One action's evidence: sources, payload, approver, time, result and its audit rows.
  api.get("/actions/:id/evidence", (c) => {
    const a = rt.actions.get(c.req.param("id"));
    const pack = evidencePack(rt.db, a);
    if (c.req.query("format") === "html")
      return c.body(evidencePackHtml(pack), 200, {
        "content-type": "text/html; charset=utf-8",
        // Payloads are untrusted text: no script, no network, an opaque origin.
        "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        "x-content-type-options": "nosniff",
      });
    return c.body(JSON.stringify(pack, null, 2), 200, {
      "content-type": "application/json",
      "content-disposition": `attachment; filename="rocky-evidence-${a.id}.json"`,
    });
  });

  // --- Deletion (typed confirmation required) ---
  api.post("/deletion", auth.localOnly(), async (c) => {
    const { target } = await body(c, DeletionBody);
    if ("everything" in target) {
      if (!deleteEverything)
        return c.json({ error: "not available in this process", code: "BAD_REQUEST" }, 400);
      // Respond first; the daemon then shuts down, deletes everything and exits.
      setTimeout(() => void deleteEverything(), 50);
      return c.json({ deleting: "everything" }, 202);
    }
    return c.json(deleteData(rt.db, rt.paths.blobs, target, { recDir: rt.paths.rec }));
  });

  api.post("/auth/codes", (c) => {
    if (!auth.isBearer(c.req.header("authorization")))
      return c.json({ error: "bootstrap codes need the install token" }, 403);
    return c.json({ code: auth.issueCode() });
  });

  // --- Ask (SSE) ---
  // With a conversationId the verified answer is saved to that chat (UI spec 5). Every ask is a
  // run in the ledger: thinking, working, then a receipt or an error. Events carry the question
  // (the user's words) and counts, never answer text, so deleting a source leaves nothing behind.
  api.post("/ask", async (c) => {
    const parsed = AskBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: z.prettifyError(parsed.error), code: "BAD_REQUEST" }, 400);
    const { conversationId, ...req } = parsed.data;
    if (conversationId && !getConversation(rt.db, conversationId))
      return c.json({ error: "No such conversation.", code: "NOT_FOUND" }, 404);
    return streamSSE(c, async (stream) => {
      let chain = Promise.resolve();
      const send = (e: AskEvent) => {
        const { type, ...data } = e;
        chain = chain.then(() => stream.writeSSE({ event: type, data: JSON.stringify(data) }));
      };
      try {
        await runAsk(rt, req, send, conversationId ? { conversationId } : {});
      } catch (err) {
        const body = errorBody(err);
        chain = chain.then(() => stream.writeSSE({ event: "error", data: JSON.stringify(body) }));
      }
      await chain;
    });
  });

  // --- Conversations (UI spec 5) ---
  api.get("/conversations", (c) => c.json({ conversations: listConversations(rt.db) }));
  api.post("/conversations", async (c) => {
    const b = await body(c, ConversationBody);
    return c.json({ id: createConversation(rt.db, b.scope ?? {}) }, 201);
  });
  api.get("/conversations/:id", (c) => {
    const conv = getConversation(rt.db, c.req.param("id"));
    return conv ? c.json(conv) : c.json({ error: "No such conversation.", code: "NOT_FOUND" }, 404);
  });
  api.delete("/conversations/:id", (c) =>
    deleteConversation(rt.db, c.req.param("id"))
      ? c.json({ deleted: true })
      : c.json({ error: "No such conversation.", code: "NOT_FOUND" }, 404),
  );

  // --- Ingest (manual import) ---
  api.post("/ingest", async (c) => {
    const parsed = IngestBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "body must be {path}", code: "BAD_REQUEST" }, 400);
    if (!fs.existsSync(parsed.data.path))
      return c.json(
        { error: `No such file or folder: ${parsed.data.path}`, code: "NOT_FOUND" },
        404,
      );
    const results = await ingestPath(rt.db, rt.paths.blobs, parsed.data.path);
    poke?.();
    return c.json({ results });
  });

  // --- Watched folders ---
  api.get("/watched-folders", (c) => c.json({ folders: listWatchedFolders(rt.db) }));

  api.post("/watched-folders", async (c) => {
    const parsed = WatchBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "body must be {path, recursive?}", code: "BAD_REQUEST" }, 400);
    let folder: ReturnType<typeof addWatchedFolder>;
    try {
      folder = addWatchedFolder(rt.db, parsed.data.path, {
        ...(parsed.data.recursive === undefined ? {} : { recursive: parsed.data.recursive }),
      });
    } catch (err) {
      return c.json({ error: errorBody(err).error, code: "BAD_REQUEST" }, 400);
    }
    await rewatch?.();
    return c.json({ folder });
  });

  api.delete("/watched-folders/:id", async (c) => {
    if (!removeWatchedFolder(rt.db, c.req.param("id")))
      return c.json({ error: "not a watched folder", code: "NOT_FOUND" }, 404);
    await rewatch?.();
    return c.json({ removed: true });
  });

  // --- Documents and the source viewer ---
  api.get("/documents/:id", (c) => {
    const doc = rt.db
      .prepare(
        "select id, title, source_type, uri, mime, blob_hash, created_at, updated_at, local_only from documents where id = ?",
      )
      .get(c.req.param("id")) as DocRow | undefined;
    if (!doc) return c.json({ error: "document not found", code: "NOT_FOUND" }, 404);
    return c.json({
      id: doc.id,
      title: doc.title,
      sourceType: doc.source_type,
      uri: doc.uri,
      mime: doc.mime,
      blobUrl: doc.blob_hash ? `/api/v1/blobs/${doc.blob_hash}` : null,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
      localOnly: doc.local_only === 1,
    });
  });

  api.get("/documents/:id/anchor", (c) => {
    const row = rt.db
      .prepare(
        `select c.anchor, c.char_start, c.char_end, d.raw_text, d.blob_hash, d.mime, d.title, d.uri, d.meta
         from chunks c join documents d on d.id = c.document_id
         where c.id = ? and d.id = ?`,
      )
      .get(c.req.query("chunk") ?? "", c.req.param("id")) as
      | {
          anchor: string;
          char_start: number;
          char_end: number;
          raw_text: string;
          blob_hash: string | null;
          mime: string | null;
          title: string;
          uri: string | null;
          meta: string;
        }
      | undefined;
    if (!row) return c.json({ error: "chunk not found in document", code: "NOT_FOUND" }, 404);
    const anchor = AnchorSchema.parse(JSON.parse(row.anchor));
    const span = { charStart: row.char_start, charEnd: row.char_end };
    if (anchor.kind === "transcript") {
      // Meetings: the audio plus the segments around the cited window (DESIGN source viewer).
      const meeting = rt.db
        .prepare("select id from meetings where document_id = ?")
        .get(c.req.param("id")) as { id: string } | undefined;
      if (meeting)
        return c.json({
          viewer: "transcript",
          title: row.title,
          meetingId: meeting.id,
          audioUrl: row.blob_hash ? `/api/v1/blobs/${row.blob_hash}` : null,
          startMs: anchor.startMs,
          endMs: anchor.endMs,
          segments: meetingSegments(rt.db, meeting.id, {
            fromMs: Math.max(0, anchor.startMs - 30_000),
            toMs: anchor.endMs + 30_000,
          }),
          anchor,
          ...span,
        });
    }
    // Connector items: the synced text, plus a deep link that opens the exact item in its app.
    const url = externalUrl(anchor, row.uri, row.meta);
    if (url)
      return c.json({
        viewer: "external",
        title: row.title,
        url,
        text: row.raw_text,
        anchor,
        ...span,
      });
    if (anchor.kind === "pdf_page" && row.blob_hash && row.mime === "application/pdf")
      return c.json({
        viewer: "pdf",
        title: row.title,
        blobUrl: `/api/v1/blobs/${row.blob_hash}`,
        page: anchor.page,
        anchor,
        ...span,
      });
    return c.json({ viewer: "text", title: row.title, text: row.raw_text, anchor, ...span });
  });

  api.delete("/documents/:id", (c) => {
    const ok = deleteDocument(rt.db, rt.paths.blobs, c.req.param("id"), rt.paths.rec);
    return ok
      ? c.json({ deleted: true })
      : c.json({ error: "document not found", code: "NOT_FOUND" }, 404);
  });

  // Only blobs that belong to a document are served; Range requests for the PDF viewer.
  api.get("/blobs/:hash", (c) => {
    const hash = c.req.param("hash");
    const doc = rt.db.prepare("select mime from documents where blob_hash = ? limit 1").get(hash) as
      | { mime: string | null }
      | undefined;
    if (!doc || !/^[0-9a-f]{64}$/.test(hash))
      return c.json({ error: "blob not found", code: "NOT_FOUND" }, 404);
    const file = blobPath(rt.paths.blobs, hash);
    if (!fs.existsSync(file))
      return c.json({ error: "blob missing on disk", code: "NOT_FOUND" }, 404);
    const size = fs.statSync(file).size;
    const mime = doc.mime ?? "application/octet-stream";
    // A stored file is untrusted content served from Rocky's own origin. The sandbox gives a
    // page opened here an opaque origin with no scripts, so a saved HTML file can't call the
    // API with the user's cookie; HTML and SVG download instead of rendering at all.
    const active = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml)/i.test(
      mime,
    );
    const headers: Record<string, string> = {
      "content-type": mime,
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
      ...(active ? { "content-disposition": "attachment" } : {}),
    };
    const m = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start > end || start >= size)
        return c.body(null, 416, { "content-range": `bytes */${size}` });
      // Streamed: an audio player seeking in a 1 GB lecture must not buffer the whole range.
      return c.body(stream(file, start, end), 206, {
        ...headers,
        "content-range": `bytes ${start}-${end}/${size}`,
        "content-length": String(end - start + 1),
      });
    }
    return c.body(stream(file, 0, size - 1), 200, { ...headers, "content-length": String(size) });
  });

  // --- Settings ---
  // Settings > Privacy (roadmap M5): is the store encrypted, and does the config agree?
  api.get("/storage", (c) => c.json(storageStatus(rt.dataDir, rt.config)));
  api.get("/settings", (c) =>
    c.json({
      localOnly: rt.config.localOnly,
      budget: rt.config.budget,
      routing: rt.config.routing,
      ollama: rt.config.ollama,
      notifications: rt.config.notifications,
      web: rt.config.web,
      understanding: rt.config.understanding,
      dataDir: rt.dataDir,
      secrets: Object.fromEntries(WRITABLE_SECRETS.map((n) => [n, rt.secrets.has(n)])),
    }),
  );

  api.put("/settings", async (c) => {
    const parsed = SettingsUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: z.prettifyError(parsed.error), code: "BAD_REQUEST" }, 400);
    const u = parsed.data;
    const next = {
      ...rt.config,
      ...(u.localOnly !== undefined ? { localOnly: u.localOnly } : {}),
      ...(u.budget ? { budget: u.budget } : {}),
      ...(u.routing ? { routing: u.routing } : {}),
      ...(u.ollama ? { ollama: u.ollama } : {}),
      ...(u.notifications ? { notifications: u.notifications } : {}),
      ...(u.web ? { web: { ...rt.config.web, ...u.web } } : {}),
      ...(u.understanding ? { understanding: u.understanding } : {}),
    };
    saveAppConfig(rt.dataDir, next);
    // The gate reads rt.config on every call, so the change applies immediately.
    Object.assign(rt.config, next);
    return c.json({
      localOnly: rt.config.localOnly,
      budget: rt.config.budget,
      routing: rt.config.routing,
      ollama: rt.config.ollama,
      notifications: rt.config.notifications,
      web: rt.config.web,
      understanding: rt.config.understanding,
    });
  });

  // Write-only: a stored key is never returned.
  api.post("/secrets/:name", auth.localOnly(), async (c) => {
    const name = c.req.param("name") as SecretName;
    if (!WRITABLE_SECRETS.includes(name))
      return c.json({ error: `unknown secret ${name}`, code: "BAD_REQUEST" }, 400);
    const parsed = SecretBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "body must be {value}", code: "BAD_REQUEST" }, 400);
    rt.secrets.set(name, parsed.data.value);
    return c.json({ stored: true });
  });

  api.get("/system/hardware", (c) => c.json(rt.hardware));
  // Help > Run diagnostics (UI spec 20): the same checks as `rocky doctor`, without --fix or --bench.
  api.post("/system/diagnostics", async (c) =>
    c.json(
      await runDoctor({
        dataDir: rt.dataDir,
        // The daemon is handed its folder; how it was chosen is the CLI's business.
        dataDirSource: "flag",
        config: rt.config,
        derivedModels: loadPolicy(rt.dataDir).ollama_models,
      }),
    ),
  );

  api.get("/usage", (c) => {
    const month = c.req.query("month") ?? new Date().toISOString().slice(0, 7);
    const m = /^(\d{4})-(\d{2})$/.exec(month);
    if (!m) return c.json({ error: "month must be YYYY-MM", code: "BAD_REQUEST" }, 400);
    const from = Date.UTC(Number(m[1]), Number(m[2]) - 1, 1);
    const to = Date.UTC(Number(m[1]), Number(m[2]), 1);
    const rows = rt.db
      .prepare(
        `select task, provider, model, local, count(*) as calls, sum(input_tokens) as inputTokens,
                sum(output_tokens) as outputTokens, sum(cost_usd) as costUsd
         from usage_log where at >= ? and at < ? group by task, provider, model, local order by costUsd desc`,
      )
      .all(from, to) as { costUsd: number; local: number }[];
    const spent = rows.filter((r) => r.local === 0).reduce((s, r) => s + r.costUsd, 0);
    return c.json({ month, spentUsd: spent, capUsd: rt.config.budget.monthlyCapUsd, rows });
  });

  registerCaptureRoutes(api, { rt, poke, body });
  registerConnectorRoutes(api, { rt, body });
  registerEventRoutes(api, { rt });
  registerNotificationRoutes(api, { rt });
  registerDeviceRoutes(api, { rt, auth });
  registerChannelRoutes(api, { rt, auth, channels });
  registerFileRoutes(api, { rt });
  registerModelRoutes(api, { rt, errorBody });
  registerMemoryRoutes(api, { rt, body });
  registerProjectRoutes(api, { rt, body, rewatch: rewatch ?? (async () => {}) });
  registerSampleRoutes(api, { rt, poke: poke ?? (() => {}) });
  registerWebRoutes(api, { rt, poke, body, ...(webResolve ? { resolve: webResolve } : {}) });
  registerOnboardingRoutes(api, { rt, body });
  registerImportRoutes(api, { rt, poke, body });

  // MCP over Streamable HTTP (PLAN §4.10): the same read-only tools as `rocky mcp`, behind the
  // token, Host and Origin checks above.
  const mcp = createRockyMcpHttpHandler({
    db: rt.db,
    embedder: rt.embedder,
    config: () => rt.config,
    version: VERSION,
    ask: localVerifiedAsk(rt),
  });
  api.all("/mcp", auth.localOnly(), (c) => mcp.fetch(c.req.raw));
  registerNotebookRoutes(api, { rt, poke, body });
  registerAssistantRoutes(api, { rt, body, errorBody, poke });

  app.route("/api/v1", api);

  if (webDir) mountWeb(app, webDir);
  return app;
}

/** Deep link for a connector anchor: a GitHub comment, a Notion block, a mail thread, an event. */
export function externalUrl(anchor: Anchor, uri: string | null, meta: string): string | null {
  if (!uri?.startsWith("https://")) return null;
  switch (anchor.kind) {
    case "github": {
      if (!anchor.commentId) return uri;
      const urls = (JSON.parse(meta || "{}") as { commentUrls?: Record<string, string> })
        .commentUrls;
      return urls?.[anchor.commentId] ?? `${uri}#issuecomment-${anchor.commentId}`;
    }
    case "notion_block":
      return `${uri.split("#")[0]}#${anchor.blockId.replace(/-/g, "")}`;
    case "row": {
      // Task comments (Linear) keep their own links.
      const urls = (JSON.parse(meta || "{}") as { commentUrls?: Record<string, string> })
        .commentUrls;
      return urls?.[anchor.rowId] ?? uri;
    }
    case "message": {
      // Slack keeps a permalink per message; mail threads open as a whole.
      const urls = (JSON.parse(meta || "{}") as { messageUrls?: Record<string, string> })
        .messageUrls;
      return urls?.[anchor.messageId] ?? uri;
    }
    case "event":
      return uri;
    default:
      return null;
  }
}

const stream = (file: string, start: number, end: number) =>
  Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream<Uint8Array>;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".mjs": "text/javascript",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon",
};

/** Serves the built web UI; unknown paths fall back to index.html (client-side routing). */
function mountWeb(app: Hono, webDir: string) {
  const root = fs.realpathSync(webDir);
  const index = path.join(root, "index.html");
  app.get("*", (c) => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    let file: string;
    try {
      file = fs.realpathSync(path.join(root, rel));
    } catch {
      file = index;
    }
    // realpath resolves "..", symlinks and junctions; anything outside the web root gets index.html.
    if (!file.startsWith(root + path.sep) || !fs.statSync(file).isFile()) file = index;
    const ext = path.extname(file);
    return c.body(fs.readFileSync(file), 200, {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'",
    });
  });
}

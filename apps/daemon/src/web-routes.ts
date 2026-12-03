import fs from "node:fs";
import { WebCaptureRequestSchema } from "@rocky/contracts";
import {
  blobPath,
  checkUrl,
  enqueue,
  getWebSnapshot,
  listWebSnapshots,
  type Resolve,
  type Runtime,
  WEB_CAPTURE_JOB,
  WebGuardError,
} from "@rocky/core";
import type { Hono } from "hono";
import type { z } from "zod";

type Body = <T>(c: { req: { json(): Promise<unknown> } }, schema: z.ZodType<T>) => Promise<T>;

const bad = (message: string) => Object.assign(new Error(message), { code: "BAD_REQUEST" });
const notFound = (message: string) => Object.assign(new Error(message), { code: "NOT_FOUND" });

/**
 * Read-only web capture (roadmap A11, D-069). POST queues one capture in its own browser process
 * and answers with the job id; the run follows on the event stream ("Saving example.com").
 * The address is checked here first so a refused one fails fast with a plain message.
 */
export function registerWebRoutes(
  api: Hono,
  {
    rt,
    poke,
    body,
    resolve,
  }: { rt: Runtime; poke?: (() => void) | undefined; body: Body; resolve?: Resolve },
): void {
  api.post("/web/captures", async (c) => {
    const { url } = await body(c, WebCaptureRequestSchema);
    try {
      await checkUrl(url, {
        blockedHosts: rt.config.web.blockedHosts,
        ...(resolve ? { resolve } : {}),
      });
    } catch (err) {
      if (err instanceof WebGuardError) throw bad(err.message);
      throw err;
    }
    // One attempt: a page that failed once is reported, not fetched again behind the user's back.
    const jobId = enqueue(rt.db, WEB_CAPTURE_JOB, { url }, { priority: 1, maxAttempts: 1 });
    poke?.();
    return c.json({ jobId }, 202);
  });

  api.get("/web/snapshots", (c) => {
    const limit = Number(c.req.query("limit") ?? 50);
    const host = c.req.query("host")?.trim();
    const documentId = c.req.query("documentId")?.trim();
    return c.json({
      snapshots: listWebSnapshots(rt.db, {
        ...(host ? { host } : {}),
        ...(documentId ? { documentId } : {}),
        limit: Number.isFinite(limit) && limit > 0 ? limit : 50,
      }),
    });
  });

  api.get("/web/snapshots/:id", (c) => {
    const snap = getWebSnapshot(rt.db, c.req.param("id"));
    if (!snap) throw notFound("No saved page with that id");
    return c.json(snap);
  });

  /**
   * The snapshot's screenshot (a JPEG Rocky made, not the site's own bytes). The page's HTML
   * is kept for its hash and never served.
   */
  api.get("/web/snapshots/:id/screenshot", (c) => {
    const snap = getWebSnapshot(rt.db, c.req.param("id"));
    if (!snap) throw notFound("No saved page with that id");
    const file = blobPath(rt.paths.blobs, snap.shotSha256);
    if (!fs.existsSync(file)) throw notFound("The screenshot is missing on disk");
    return c.body(new Uint8Array(fs.readFileSync(file)), 200, {
      "content-type": "image/jpeg",
      "cache-control": "private, max-age=86400, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
    });
  });
}

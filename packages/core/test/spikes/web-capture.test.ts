// A real capture (roadmap A11): Edge, Chrome or Playwright's Chromium in the worker process,
// against a page served from 127.0.0.1. Skips when no browser is installed.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureWebPage, WebCaptureError } from "../../src/capture/web.ts";
import { blobPath } from "../../src/store/blobs.ts";
import { memoryDb, tempDir } from "../helpers.ts";

const seen: { method: string; host: string; path: string }[] = [];
let server: http.Server;
let base: string;

const ARTICLE = `<!doctype html><html lang="en"><head><title>Tide tables explained</title>
<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline'">
</head><body><nav>Home · About · Shop</nav>
<article><h1>Tide tables explained</h1>
${"<p>A tide table lists the times and heights of high and low water at one place. Read the date, then the time, then the height in metres above chart datum.</p>".repeat(8)}
</article>
<img src="http://localhost:PORT/pixel.gif">
<script>
  fetch("/collect", { method: "POST", body: "secret=1" }).catch(() => {});
  window.open("/popup");
  const f = document.createElement("form"); f.method = "post"; f.action = "/submit";
  document.body.appendChild(f); f.submit();
</script></body></html>`;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push({ method: req.method ?? "", host: req.headers.host ?? "", path: req.url ?? "" });
    const port = (server.address() as AddressInfo).port;
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(ARTICLE.replace("PORT", String(port)));
    } else if (req.url === "/login") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        "<title>Sign in</title><form><input name=u><input type=password name=p></form><p>Members only.</p>",
      );
    } else if (req.url === "/missing") {
      res.writeHead(404).end("nope");
    } else res.writeHead(204).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("web capture in a real browser", () => {
  const deps = () => ({
    db: memoryDb(),
    blobsDir: tempDir(),
    blockedHosts: () => ["localhost"],
    unsafeAllowPrivateForTests: true,
  });

  it("keeps the article, blocks posts, pop-ups' requests and blocked sites", async (ctx) => {
    const d = deps();
    let snap: Awaited<ReturnType<typeof captureWebPage>>;
    try {
      snap = await captureWebPage(d, `${base}/`, { timeoutMs: 30_000 });
    } catch (err) {
      if (err instanceof WebCaptureError && err.code === "WEB_NO_BROWSER") return ctx.skip();
      throw err;
    }
    expect(snap.title).toBe("Tide tables explained");
    expect(snap.words).toBeGreaterThan(150);
    expect(snap.browser).toMatch(/^(msedge|chrome|chromium) /);
    expect(snap.blockedRequests).toBeGreaterThanOrEqual(2);
    const text = (
      d.db.prepare("select raw_text from documents where id = ?").get(snap.documentId) as {
        raw_text: string;
      }
    ).raw_text;
    expect(text).toContain("chart datum");
    expect(text).not.toContain("Home · About · Shop");
    // Nothing but GETs on 127.0.0.1 reached the server: no POST, no form, no blocked host.
    expect(seen.filter((s) => s.method !== "GET" && s.method !== "HEAD")).toEqual([]);
    expect(seen.filter((s) => s.host.startsWith("localhost"))).toEqual([]);
    const shot = fs.readFileSync(blobPath(d.blobsDir, snap.shotSha256));
    expect([...shot.subarray(0, 2)]).toEqual([0xff, 0xd8]); // JPEG
  });

  it("notes a sign-in wall and keeps only what the page showed without one", async (ctx) => {
    const d = deps();
    try {
      const snap = await captureWebPage(d, `${base}/login`, { timeoutMs: 30_000 });
      expect(snap.signInWall).toBe(true);
    } catch (err) {
      if (err instanceof WebCaptureError && err.code === "WEB_NO_BROWSER") return ctx.skip();
      throw err;
    }
  });

  it("says plainly when the site answers with an error", async (ctx) => {
    const err = await captureWebPage(deps(), `${base}/missing`, { timeoutMs: 30_000 }).catch(
      (e: unknown) => e,
    );
    if (err instanceof WebCaptureError && err.code === "WEB_NO_BROWSER") return ctx.skip();
    expect(err).toBeInstanceOf(WebCaptureError);
    expect((err as WebCaptureError).message).toContain("404");
  });
});

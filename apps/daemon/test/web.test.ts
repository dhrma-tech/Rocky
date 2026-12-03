// Web capture routes (roadmap A11, D-069): queue a capture, follow it on the event stream,
// list and open snapshots, serve the screenshot (never the HTML), block a site in Settings.
import fs from "node:fs";
import type { WebSnapshot } from "@rocky/contracts";
import { eventsAfter, memorySecrets, openRuntime, type Runtime, type RunWorker } from "@rocky/core";
import type { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeEmbedder, tempDir } from "../../../packages/core/test/helpers.ts";
import { HW_HIGH } from "../../../packages/core/test/router-helpers.ts";
import { createApp } from "../src/app.ts";
import { Auth } from "../src/auth.ts";

const PORT = 7337;
const TOKEN = "t".repeat(64);
const H = { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}` };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

let dir: string;
let rt: Runtime;
let app: Hono;
let urls: string[];

/** DNS for the address check: everything is public except inside.example. */
const resolve = async (h: string) => (h === "inside.example" ? ["10.0.0.7"] : ["93.184.215.14"]);

const worker: RunWorker = async (req) => {
  urls.push(req.url);
  return {
    ok: true,
    finalUrl: req.url,
    title: "Tide tables",
    html: "<html><body><script>alert(1)</script><article><h1>Tide tables</h1><p>High water is at 06:12.</p></article></body></html>",
    readable: {
      title: "Tide tables",
      content: "<h1>Tide tables</h1><p>High water is at 06:12.</p>",
      byline: null,
      siteName: "Harbour",
      lang: "en",
    },
    screenshot: JPEG,
    browser: "fake 1.0",
    signInWall: false,
    blockedRequests: 2,
    steps: [{ at: 1, line: "Loading example.com" }],
  };
};

beforeEach(async () => {
  dir = tempDir();
  urls = [];
  const emb = fakeEmbedder();
  rt = await openRuntime({
    dataDir: dir,
    secrets: memorySecrets(),
    hardware: { ...HW_HIGH, platform: "win32", release: "x", cpu: "x", cores: 4 },
    webWorker: worker,
    webResolve: resolve,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const { input: texts } = JSON.parse(String(init?.body)) as { input: string[] };
      void input;
      return Response.json({ embeddings: (await emb.embed(texts, "document")).map((v) => [...v]) });
    }) as typeof globalThis.fetch,
  });
  app = createApp({ rt, auth: new Auth({ token: TOKEN, port: PORT }), webResolve: resolve });
});
afterEach(() => {
  rt.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const req = (p: string, init: RequestInit = {}) =>
  app.request(`http://127.0.0.1:${PORT}/api/v1${p}`, {
    ...init,
    headers: { ...H, ...init.headers },
  });
const json = async <T = unknown>(p: string, init: RequestInit = {}) => {
  const res = await req(p, init);
  return { status: res.status, body: (await res.json()) as T };
};
const post = <T = unknown>(p: string, body: unknown) =>
  json<T>(p, { method: "POST", body: JSON.stringify(body) });

describe("web capture API", () => {
  it("queues a capture, runs it as a browsing job and lists the snapshot", async () => {
    const { status, body } = await post<{ jobId: string }>("/web/captures", {
      url: "https://example.com/tides",
    });
    expect(status).toBe(202);
    await rt.drainJobs();
    expect(urls).toEqual(["https://example.com/tides"]);

    const list = await json<{ snapshots: WebSnapshot[] }>("/web/snapshots");
    expect(list.body.snapshots).toHaveLength(1);
    const snap = list.body.snapshots[0] as WebSnapshot;
    expect(snap).toMatchObject({ title: "Tide tables", blockedRequests: 2, signInWall: false });

    const one = await json<WebSnapshot>(`/web/snapshots/${snap.id}`);
    expect(one.body.textSha256).toBe(snap.textSha256);
    expect((await json(`/web/snapshots/nope`)).status).toBe(404);

    // The run shows as browsing and ends with a receipt that says what didn't happen.
    const kinds = eventsAfter(rt.db, 0, { runId: body.jobId }) as unknown as Record<
      string,
      unknown
    >[];
    expect(kinds.some((e) => e.kind === "status" && e.state === "browsing")).toBe(true);
    expect(
      kinds.some((e) => e.kind === "receipt" && e.notDone === "no sign-in, nothing submitted"),
    ).toBe(true);
  });

  it("serves the screenshot as a sandboxed JPEG and never the page's HTML", async () => {
    await post("/web/captures", { url: "https://example.com/tides" });
    await rt.drainJobs();
    const [snap] = (await json<{ snapshots: WebSnapshot[] }>("/web/snapshots")).body.snapshots;
    const shot = await req(`/web/snapshots/${snap?.id}/screenshot`);
    expect(shot.status).toBe(200);
    expect(shot.headers.get("content-type")).toBe("image/jpeg");
    expect(shot.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await shot.arrayBuffer())).toEqual(JPEG);
    // The HTML blob is not a document blob, so the blob route refuses it.
    expect((await req(`/blobs/${snap?.htmlSha256}`)).status).toBe(404);
  });

  it("refuses private, local and blocked addresses before queueing anything", async () => {
    for (const url of [
      "http://127.0.0.1:7337/api/v1/settings",
      "http://localhost/",
      "https://inside.example/",
      "file:///C:/Windows/win.ini",
      "https://user:pw@example.com/",
    ]) {
      const r = await post<{ code: string }>("/web/captures", { url });
      expect(r.status, url).toBe(400);
    }
    const put = await json("/settings", {
      method: "PUT",
      body: JSON.stringify({ web: { blockedHosts: ["Example.com"] } }),
    });
    expect(put.status).toBe(200);
    expect(
      (await json<{ web: { blockedHosts: string[] } }>("/settings")).body.web.blockedHosts,
    ).toEqual(["example.com"]);
    const blocked = await post<{ error: string }>("/web/captures", {
      url: "https://news.example.com/a",
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toContain("blocked");
    expect(
      rt.db.prepare("select count(*) as n from jobs where type = 'web_capture'").get(),
    ).toEqual({ n: 0 });
  });
});

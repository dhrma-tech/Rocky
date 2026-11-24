// Stored files are untrusted content served from Rocky's own origin. A saved HTML page must not
// run script there (it would hold the user's cookie and could call the API).
import fs from "node:fs";
import path from "node:path";
import { ingestFile, memorySecrets, openRuntime, type Runtime } from "@rocky/core";
import type { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../../packages/core/test/helpers.ts";
import { HW_HIGH } from "../../../packages/core/test/router-helpers.ts";
import { createApp } from "../src/app.ts";
import { Auth } from "../src/auth.ts";

const PORT = 7337;
const TOKEN = "t".repeat(64);

let dir: string;
let rt: Runtime;
let app: Hono;

beforeEach(async () => {
  dir = tempDir();
  rt = await openRuntime({
    dataDir: dir,
    secrets: memorySecrets(),
    hardware: { ...HW_HIGH, platform: "win32", release: "x", cpu: "x", cores: 4 },
  });
  app = createApp({ rt, auth: new Auth({ token: TOKEN, port: PORT }) });
});
afterEach(() => {
  rt.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const get = (p: string) =>
  app.request(`http://127.0.0.1:${PORT}${p}`, {
    headers: { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}` },
  });

async function blobOf(name: string, body: string): Promise<string> {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  const res = await ingestFile(rt.db, rt.paths.blobs, file);
  if (res.status === "skipped") throw new Error(res.reason);
  const row = rt.db.prepare("select blob_hash from documents where id = ?").get(res.documentId) as {
    blob_hash: string;
  };
  return row.blob_hash;
}

describe("GET /blobs/:hash", () => {
  it("serves a saved HTML page sandboxed, without sniffing, as a download", async () => {
    const hash = await blobOf(
      "evil.html",
      "<html><title>x</title><body><p>Hello there.</p><script>fetch('/api/v1/actions')</script></body></html>",
    );
    const res = await get(`/api/v1/blobs/${hash}`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp.split(";")[0]?.trim()).toBe("sandbox");
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("allow-scripts");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  it("keeps plain files inline but still sandboxed", async () => {
    const hash = await blobOf("notes.txt", "Just some notes, long enough to keep.");
    const res = await get(`/api/v1/blobs/${hash}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toMatch(/^sandbox;/);
    expect(res.headers.get("content-disposition")).toBeNull();
  });
});

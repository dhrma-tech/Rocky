/**
 * The web capture worker (roadmap A11, D-069). Runs in its own process, one capture per process,
 * with no keychain view and a trimmed environment. It opens one page in a fresh browser profile
 * (no cookies, no saved logins), never types, clicks or submits, lets only public GET/HEAD
 * requests out, and sends back the page's HTML, its readable part and a screenshot. The parent
 * stores them; nothing here touches the database.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { requestGuard } from "./web-guard.ts";

export interface WorkerRequest {
  url: string;
  blockedHosts: string[];
  timeoutMs: number;
  /** Test seam: lets a test serve pages from 127.0.0.1. Never set from the HTTP API. */
  unsafeAllowPrivateForTests?: boolean;
}

export interface Readable {
  title: string | null;
  content: string | null;
  byline: string | null;
  siteName: string | null;
  lang: string | null;
}

export type WorkerResult =
  | {
      ok: true;
      finalUrl: string;
      title: string;
      html: string;
      readable: Readable | null;
      screenshot: Uint8Array;
      browser: string;
      signInWall: boolean;
      blockedRequests: number;
      steps: { at: number; line: string }[];
    }
  | { ok: false; code: WorkerErrorCode; message: string };

export type WorkerErrorCode =
  | "NO_BROWSER"
  | "ADDRESS_REFUSED"
  | "NAV_FAILED"
  | "TIMEOUT"
  | "TOO_LARGE"
  | "CRASHED";

const MAX_HTML_BYTES = 8 * 1024 ** 2;
const MAX_SHOT_HEIGHT = 8000;
const VIEWPORT = { width: 1280, height: 800 };

/** Edge ships with Windows; Chrome is common elsewhere; Playwright's own Chromium last. */
const CHANNELS = ["msedge", "chrome", undefined] as const;

async function launch(): Promise<{ browser: Browser; name: string } | null> {
  const { chromium } = await import("playwright-core");
  for (const channel of CHANNELS) {
    try {
      const browser = await chromium.launch({
        headless: true,
        ...(channel ? { channel } : {}),
        // No extensions, no first-run UI, no background networking of the browser's own.
        args: ["--disable-extensions", "--no-first-run", "--disable-background-networking"],
      });
      return { browser, name: `${channel ?? "chromium"} ${browser.version()}` };
    } catch {
      // Not installed; try the next one.
    }
  }
  return null;
}

function readabilitySource(): string {
  const req = createRequire(import.meta.url);
  return fs.readFileSync(req.resolve("@mozilla/readability/Readability.js"), "utf8");
}

async function capture(req: WorkerRequest): Promise<WorkerResult> {
  const t0 = Date.now();
  const steps: { at: number; line: string }[] = [];
  const step = (line: string) => steps.push({ at: Date.now(), line });
  const allowed = requestGuard({
    blockedHosts: req.blockedHosts,
    ...(req.unsafeAllowPrivateForTests ? { allowPrivate: true } : {}),
  });

  if (!(await allowed(req.url)))
    return {
      ok: false,
      code: "ADDRESS_REFUSED",
      message: "Rocky saves public pages only, not this network or a site you blocked.",
    };

  const launched = await launch();
  if (!launched)
    return {
      ok: false,
      code: "NO_BROWSER",
      message: "No browser found. Install Microsoft Edge or Google Chrome, then try again.",
    };
  const { browser, name } = launched;
  step(`Opened a fresh ${name.split(" ")[0]} window with no sign-ins`);
  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext({
      viewport: VIEWPORT,
      acceptDownloads: false,
      serviceWorkers: "block",
      permissions: [],
      javaScriptEnabled: true,
      ignoreHTTPSErrors: false,
    });
    let blocked = 0;
    let firstNavigation = true;
    await context.route("**/*", async (route) => {
      const r = route.request();
      const method = r.method();
      // The address we were asked for, and any redirect on the way to it.
      const initial = r.isNavigationRequest() && (firstNavigation || r.redirectedFrom() !== null);
      if (r.isNavigationRequest()) firstNavigation = false;
      // Read-only: nothing is posted, uploaded or submitted, even by the page's own scripts.
      if ((method !== "GET" && method !== "HEAD") || !(await allowed(r.url()))) {
        blocked++;
        // A later navigation the page starts itself (a form submit, a script redirect) is
        // answered "204 No Content" without reaching the network, so the browser stays on the
        // page it loaded; aborting would replace it with an error page.
        if (r.isNavigationRequest() && !initial) return route.fulfill({ status: 204, body: "" });
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });
    await context.routeWebSocket(/.*/, (ws) => {
      blocked++;
      return ws.close();
    });
    // Pop-ups and new tabs are closed as they open; only the first page is kept.
    let first: Page | undefined;
    context.on("page", (p: Page) => {
      if (first && p !== first) void p.close();
    });
    const page = await context.newPage();
    first = page;
    page.on("dialog", (d) => void d.dismiss());

    const deadline = t0 + req.timeoutMs;
    const left = () => Math.max(1000, deadline - Date.now());
    step(`Loading ${new URL(req.url).host}`);
    let res: Awaited<ReturnType<Page["goto"]>>;
    try {
      // "commit", then wait for load on its own: a page that starts another navigation while
      // loading (answered 204 above) would otherwise leave goto waiting for it.
      res = await page.goto(req.url, { waitUntil: "commit", timeout: left() });
      await page
        .waitForLoadState("load", { timeout: Math.min(20_000, left()) })
        .catch(() => undefined);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Timeout/i.test(msg))
        return { ok: false, code: "TIMEOUT", message: "The page took too long to load." };
      return {
        ok: false,
        code: "NAV_FAILED",
        message: /ERR_BLOCKED_BY_CLIENT/.test(msg)
          ? "Rocky saves public pages only, not this network or a site you blocked."
          : `The page didn't open (${msg.split("\n")[0]?.slice(0, 160)}).`,
      };
    }
    if (res && res.status() >= 400)
      return {
        ok: false,
        code: "NAV_FAILED",
        message: `The site answered ${res.status()} ${res.statusText()}.`.trim(),
      };
    // Let late scripts settle, but don't wait on pages that never go quiet.
    await page
      .waitForLoadState("networkidle", { timeout: Math.min(5000, left()) })
      .catch(() => undefined);
    step("Page loaded; reading it");

    const finalUrl = page.url();
    if (!(await allowed(finalUrl)))
      return {
        ok: false,
        code: "ADDRESS_REFUSED",
        message: "The page redirected to an address Rocky doesn't load.",
      };
    const title = (await page.title()).trim();
    const html = await page.content();
    if (Buffer.byteLength(html) > MAX_HTML_BYTES)
      return { ok: false, code: "TOO_LARGE", message: "The page is larger than 8 MB." };
    const signInWall = await page
      .locator("input[type=password]")
      .first()
      .isVisible()
      .catch(() => false);
    // Readability runs on a copy of the DOM, through the DevTools protocol (not a script tag),
    // so the page's content security policy doesn't stop it. The result is page content and
    // stays untrusted.
    const src = readabilitySource();
    const readable = (await page
      .evaluate(
        `(() => { ${src}\n; const a = new Readability(document.cloneNode(true)).parse();
          return a ? { title: a.title ?? null, content: a.content ?? null, byline: a.byline ?? null,
            siteName: a.siteName ?? null, lang: a.lang ?? null } : null; })()`,
      )
      .catch(() => null)) as Readable | null;
    const fullHeight = await page
      .evaluate("document.documentElement.scrollHeight")
      .then((h) => (typeof h === "number" ? h : VIEWPORT.height))
      .catch(() => VIEWPORT.height);
    const screenshot = await page.screenshot({
      type: "jpeg",
      quality: 70,
      clip: {
        x: 0,
        y: 0,
        width: VIEWPORT.width,
        height: Math.max(VIEWPORT.height, Math.min(fullHeight, MAX_SHOT_HEIGHT)),
      },
      fullPage: true,
      timeout: left(),
    });
    step("Saved the text and a picture of the page");
    return {
      ok: true,
      finalUrl,
      title,
      html,
      readable,
      screenshot: new Uint8Array(screenshot),
      browser: name,
      signInWall,
      blockedRequests: blocked,
      steps,
    };
  } finally {
    await context?.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

// One request per process: answer it, then exit.
if (process.send) {
  process.once("message", (m: unknown) => {
    capture(m as WorkerRequest)
      .catch(
        (err): WorkerResult => ({
          ok: false,
          code: "CRASHED",
          message: err instanceof Error ? err.message.split("\n")[0]?.slice(0, 300) || "" : "",
        }),
      )
      .then((r) => process.send?.(r, () => process.exit(0)));
  });
}

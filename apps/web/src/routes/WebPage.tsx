import type { WebSnapshot } from "@rocky/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Ban, ExternalLink, Globe, Lock, RefreshCw } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { api, files, watchJob, web } from "../api.ts";
import {
  Banner,
  Button,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  Skeleton,
  useToast,
} from "../ui/index.tsx";
import "./screens.css";

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
};

type Capture =
  | { state: "idle" }
  | { state: "running"; url: string }
  | { state: "failed"; url: string; message: string };

/**
 * Web pages (roadmap A11, UI spec 9, D-003, D-069). Rocky saves a public page once, in a
 * separate browser with no sign-in and no form submission, and keeps its readable text as a
 * cited, untrusted source. This screen is the snapshot viewer: the screenshot in a read-only
 * frame, who was in control, the last steps, the other snapshots of the same site. Live
 * take-over stays off: Rocky never drives a browser for you.
 */
export function WebPage() {
  const { s } = useSearch({ from: "/web" });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [url, setUrl] = useState("");
  const [capture, setCapture] = useState<Capture>({ state: "idle" });
  const list = useQuery({ queryKey: ["web-snapshots"], queryFn: () => web.list({ limit: 100 }) });
  const snapshots = list.data?.snapshots ?? [];
  const selectedId = s ?? snapshots[0]?.id;
  const selected = useQuery({
    queryKey: ["web-snapshot", selectedId],
    queryFn: () => web.get(selectedId as string),
    enabled: selectedId !== undefined,
    initialData: () => snapshots.find((x) => x.id === selectedId),
  });
  const select = (id: string) => void navigate({ to: "/web", search: { s: id } });

  const start = useMutation({
    mutationFn: (u: string) => web.capture(u),
    onSuccess: ({ jobId }, u) => {
      setCapture({ state: "running", url: u });
      setUrl("");
      const stop = watchJob(jobId, (e) => {
        if (e.status === "done") {
          stop();
          setCapture({ state: "idle" });
          void qc.invalidateQueries({ queryKey: ["web-snapshots"] }).then(() => {
            const newest = qc.getQueryData<{ snapshots: WebSnapshot[] }>(["web-snapshots"])
              ?.snapshots[0];
            if (newest) select(newest.id);
          });
        } else if (e.status === "failed") {
          stop();
          setCapture({
            state: "failed",
            url: u,
            message: e.error ?? "The browser closed unexpectedly.",
          });
        }
      });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const u = url.trim();
    if (!u) return;
    start.mutate(/^https?:\/\//i.test(u) ? u : `https://${u}`);
  };

  let viewer: React.ReactNode;
  if (capture.state === "running")
    viewer = (
      <div className="rk-web__frame rk-web__frame--loading" role="status">
        <p className="rk-muted" style={{ margin: 0 }}>
          Starting the browser… Rocky is saving {hostOf(capture.url)}.
        </p>
      </div>
    );
  else if (list.isLoading) viewer = <Skeleton rows={1} height={420} label="Loading saved pages" />;
  else if (list.error)
    viewer = (
      <ErrorState
        title="Couldn't load saved pages."
        happened={list.error.message}
        rockyDid="Nothing was changed."
        fix={
          <Button variant="primary" onClick={() => void list.refetch()}>
            Retry
          </Button>
        }
      />
    );
  else if (!selected.data)
    viewer = (
      <EmptyState headline="Rocky isn't using a browser right now.">
        Paste a public address above. Rocky saves what the page shows without signing in, so you can
        ask about it and every answer cites the snapshot.
      </EmptyState>
    );
  else viewer = <Viewer snap={selected.data} onSelect={select} />;

  return (
    <div className="rk-page rk-page--wide">
      <header className="rk-page__head">
        <h1 className="rk-title">Web pages</h1>
        <span className="rk-small rk-muted">
          Saved once, read-only. No sign-in, nothing typed or submitted.
        </span>
      </header>
      <form className="rk-web__form" onSubmit={submit}>
        <Input
          label="Address of a public page"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/article"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
        />
        <Button
          type="submit"
          variant="primary"
          loading={(start.isPending || capture.state === "running") && "Saving…"}
          icon={<Globe size={16} strokeWidth={1.5} aria-hidden />}
        >
          Save page
        </Button>
      </form>
      {start.error && (
        <p role="alert" className="rk-small rk-web__refused">
          {start.error.message}
        </p>
      )}
      {capture.state === "failed" && (
        <Banner
          tone="error"
          title="The browser closed unexpectedly."
          actions={<Button onClick={() => start.mutate(capture.url)}>Reopen</Button>}
          onDismiss={() => setCapture({ state: "idle" })}
        >
          {capture.message} Rocky saved nothing from {hostOf(capture.url)}.
          {selected.data ? " The last good snapshot stays on screen." : ""}
        </Banner>
      )}
      <div className="rk-web">
        <div className="rk-web__main">{viewer}</div>
        {snapshots.length > 0 && (
          <nav className="rk-web__side" aria-label="Saved pages">
            <h2 className="rk-h3">Saved pages</h2>
            <ul className="rk-web__list">
              {snapshots.map((x) => (
                <li key={x.id}>
                  <button
                    type="button"
                    className="rk-web__item"
                    aria-current={x.id === selectedId ? "true" : undefined}
                    onClick={() => select(x.id)}
                  >
                    <span className="rk-web__item-title">{x.title}</span>
                    <span className="rk-small rk-muted">
                      {hostOf(x.finalUrl)} · <span className="rk-nums">{when(x.capturedAt)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
    </div>
  );
}

function Viewer({ snap, onSelect }: { snap: WebSnapshot; onSelect: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const host = hostOf(snap.finalUrl);
  const [confirmForget, setConfirmForget] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const strip = useQuery({
    queryKey: ["web-snapshots", host],
    queryFn: () => web.list({ host, limit: 12 }),
  });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const blocked = settings.data?.web.blockedHosts.includes(host) ?? false;
  const again = useMutation({ mutationFn: () => web.capture(snap.finalUrl) });
  useEffect(() => {
    if (!again.data) return;
    toast({ text: `Saving ${host} again. The new snapshot appears when it's ready.` });
    const stop = watchJob(again.data.jobId, (e) => {
      if (e.status === "done" || e.status === "failed") {
        stop();
        void qc.invalidateQueries({ queryKey: ["web-snapshots"] });
        if (e.status !== "done") toast({ text: e.error ?? "The browser closed unexpectedly." });
      }
    });
    return stop;
  }, [again.data, host, qc, toast]);
  const block = useMutation({
    mutationFn: async () => {
      const current = settings.data?.web.blockedHosts ?? [];
      return api.saveSettings({ web: { blockedHosts: [...new Set([...current, host])] } });
    },
    onSuccess: (next) => {
      setConfirmBlock(false);
      qc.setQueryData(["settings"], (old: object | undefined) => ({ ...old, ...next }));
      toast({ text: `Rocky won't load ${host} again. Unblock it in Settings › Privacy.` });
    },
  });
  const forget = useMutation({
    mutationFn: () => files.forget(snap.documentId),
    onSuccess: () => {
      setConfirmForget(false);
      void qc.invalidateQueries({ queryKey: ["web-snapshots"] });
      void navigate({ to: "/web", search: {} });
      toast({ text: `Rocky forgot this snapshot of ${host}.` });
    },
  });
  const lastSteps = snap.steps.slice(-5);
  const caption = lastSteps.at(-1)?.line ?? "Saved";

  return (
    <article className="rk-web__viewer" aria-label={`Snapshot of ${snap.title}`}>
      <div className="rk-web__address">
        <Lock size={14} strokeWidth={1.5} aria-hidden />
        <span className="rk-web__url" title={snap.finalUrl}>
          {snap.finalUrl}
        </span>
        <span className="rk-small rk-muted rk-nums">{when(snap.capturedAt)}</span>
      </div>
      {snap.signInWall && (
        <Banner tone="warning" title="Rocky stopped at a sign-in.">
          Rocky never signs in. It kept only what the page showed without one.
        </Banner>
      )}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable frame must take keyboard focus (WCAG 2.1.1). */}
      <section className="rk-web__frame" tabIndex={0} aria-label="Page snapshot">
        <img
          src={web.screenshotUrl(snap.id)}
          alt={`Screenshot of ${snap.title} as Rocky saw it`}
          className="rk-web__shot"
          loading="lazy"
        />
      </section>
      <div className="rk-web__control">
        <span className="rk-web__control-text">
          <strong>Read-only snapshot.</strong> Rocky was in control for this one visit and didn't
          sign in, type or submit anything.
        </span>
        <Button disabled aria-describedby="rk-web-takeover">
          Take over
        </Button>
        <span id="rk-web-takeover" className="rk-small rk-muted">
          Take-over is off: Rocky only saves pages, it never browses for you.
        </span>
      </div>
      <p className="rk-web__caption">{caption}</p>
      <div className="rk-web__actions">
        <Button
          onClick={() =>
            void navigate({
              to: "/ask",
              search: { q: `What does the saved page "${snap.title}" say?` },
            })
          }
        >
          Ask about this page
        </Button>
        <Button
          icon={<RefreshCw size={16} strokeWidth={1.5} aria-hidden />}
          loading={again.isPending && "Saving…"}
          disabled={blocked}
          onClick={() => again.mutate()}
        >
          Save snapshot again
        </Button>
        <a
          className="rk-button rk-button--secondary"
          href={snap.finalUrl}
          target="_blank"
          rel="noreferrer noopener"
        >
          <ExternalLink size={16} strokeWidth={1.5} aria-hidden /> Open in my browser
        </a>
        <Button
          variant="tertiary"
          icon={<Ban size={16} strokeWidth={1.5} aria-hidden />}
          disabled={blocked}
          onClick={() => setConfirmBlock(true)}
        >
          {blocked ? "Site blocked" : "Block this site"}
        </Button>
        <Button variant="tertiary" onClick={() => setConfirmForget(true)}>
          Forget snapshot
        </Button>
      </div>
      {again.error && (
        <p role="alert" className="rk-small" style={{ margin: 0 }}>
          {again.error.message}
        </p>
      )}

      <section className="rk-web__facts" aria-label="What Rocky kept">
        <h2 className="rk-h3">What Rocky kept</h2>
        <dl className="rk-web__dl">
          <dt>Words kept as a source</dt>
          <dd className="rk-nums">{snap.words.toLocaleString()}</dd>
          <dt>Requests refused</dt>
          <dd className="rk-nums">
            {snap.blockedRequests.toLocaleString()}
            <span className="rk-small rk-muted"> (private addresses, blocked sites, uploads)</span>
          </dd>
          <dt>Browser</dt>
          <dd>{snap.browser}</dd>
          <dt>Text fingerprint</dt>
          <dd className="rk-mono rk-small rk-web__hash">{snap.textSha256}</dd>
        </dl>
        <h2 className="rk-h3">Last steps</h2>
        <ol className="rk-web__steps">
          {lastSteps.map((st) => (
            <li key={`${st.at}-${st.line}`}>
              <span className="rk-nums rk-small rk-muted">
                {new Date(st.at).toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </span>{" "}
              {st.line}
            </li>
          ))}
        </ol>
      </section>

      {(strip.data?.snapshots.length ?? 0) > 1 && (
        <section aria-label={`Other snapshots of ${host}`}>
          <h2 className="rk-h3">Snapshots of {host}</h2>
          <ul className="rk-web__strip">
            {strip.data?.snapshots.map((x) => (
              <li key={x.id}>
                <button
                  type="button"
                  className="rk-web__thumb"
                  aria-current={x.id === snap.id ? "true" : undefined}
                  onClick={() => onSelect(x.id)}
                >
                  <img src={web.screenshotUrl(x.id)} alt="" loading="lazy" />
                  <span className="rk-small rk-nums">{when(x.capturedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Modal
        open={confirmBlock}
        onClose={() => setConfirmBlock(false)}
        title={`Block ${host}?`}
        actions={
          <>
            <Button variant="tertiary" onClick={() => setConfirmBlock(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={block.isPending && "Blocking…"}
              onClick={() => block.mutate()}
            >
              Block
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Rocky won't save pages from {host} or its subdomains, and a capture of another site won't
          load anything from it. Snapshots you already have stay until you forget them.
        </p>
        {block.error && (
          <p role="alert" className="rk-small">
            {block.error.message}
          </p>
        )}
      </Modal>
      <Modal
        open={confirmForget}
        onClose={() => setConfirmForget(false)}
        title="Forget this snapshot?"
        actions={
          <>
            <Button variant="tertiary" onClick={() => setConfirmForget(false)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              loading={forget.isPending && "Forgetting…"}
              onClick={() => forget.mutate()}
            >
              Forget
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Rocky removes the saved text, the screenshot and any citations to it. The page on the web
          isn't affected.
        </p>
        {forget.error && (
          <p role="alert" className="rk-small">
            {forget.error.message}
          </p>
        )}
      </Modal>
    </article>
  );
}

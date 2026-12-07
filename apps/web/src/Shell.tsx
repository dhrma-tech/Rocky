import type { NotificationPrefs } from "@rocky/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Bell,
  BookOpen,
  Brain,
  CalendarCheck,
  CircleHelp,
  Ellipsis,
  Files,
  FolderOpen,
  Globe,
  Hand,
  House,
  ListChecks,
  type LucideIcon,
  MessageSquare,
  Plug,
  Search,
  Settings,
} from "lucide-react";
import {
  type CSSProperties,
  type FocusEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { LiveProvider, useLive, useOverallState } from "./agent-ui/live.tsx";
import { Pebble } from "./agent-ui/Pebble.tsx";
import { activeRuns } from "./agent-ui/runs.ts";
import { StatusChip } from "./agent-ui/StatusChip.tsx";
import { ApiError, api, onAnotherDevice, onboarding, type Swatch } from "./api.ts";
import { CommandPalette, openPalette, paletteShortcut } from "./CommandPalette.tsx";
import { RecordingPill } from "./components/capture.tsx";
import { type Boundary, LocalBadge } from "./components/trust.tsx";
import { GlobalHelpKeys } from "./help/shortcuts.tsx";
import { NotificationBell, useNotifications, useSystemNotifications } from "./notifications.tsx";
import { TaskCreator } from "./TaskCreator.tsx";
import { Avatar, Banner, Button, Drawer, IconButton, ToastProvider } from "./ui/index.tsx";
import "./shell.css";

/**
 * App shell (UI spec "App shell", docs/DECISIONS.md D-018). Sidebar: Today, Approvals, Projects,
 * Tasks; Library: Memory, Files, Notebooks, Commitments, Integrations; footer: notifications
 * (bell), Help, Settings, your profile, search (Ctrl+K). Rocky's pebble and state chip sit at the
 * top so the agent's state shows on every screen.
 *
 * From 600px up the sidebar floats over the page and stays hidden until wanted (D-080): resting
 * the pointer on the left edge opens it and leaving closes it; Ctrl+B, a click or tap on the edge,
 * or Tab onto the edge handle opens it and holds it until Esc, a click outside or a navigation.
 * A pill slides between destinations as the page changes.
 *
 * Phones (UI spec 23, under 600px): a top bar with the pebble and state, and a bottom tab bar
 * (Today, Approvals, Tasks, Chat, More); everything else lives in the More sheet.
 */

interface NavItem {
  to:
    | "/"
    | "/approvals"
    | "/projects"
    | "/tasks"
    | "/memory"
    | "/files"
    | "/web"
    | "/notebooks"
    | "/commitments"
    | "/connectors"
    | "/settings"
    | "/help"
    | "/ask"
    | "/notifications";
  label: string;
  icon: LucideIcon;
}
const PRIMARY: NavItem[] = [
  { to: "/", label: "Today", icon: House },
  { to: "/approvals", label: "Approvals", icon: Hand },
  { to: "/projects", label: "Projects", icon: FolderOpen },
  { to: "/tasks", label: "Tasks", icon: ListChecks },
];
const LIBRARY: NavItem[] = [
  { to: "/memory", label: "Memory", icon: Brain },
  { to: "/files", label: "Files", icon: Files },
  { to: "/web", label: "Web pages", icon: Globe },
  { to: "/notebooks", label: "Notebooks", icon: BookOpen },
  { to: "/commitments", label: "Commitments", icon: CalendarCheck },
  { to: "/connectors", label: "Integrations", icon: Plug },
];
const FOOTER: NavItem[] = [
  { to: "/help", label: "Help", icon: CircleHelp },
  { to: "/settings", label: "Settings", icon: Settings },
];
/** The phone tab bar (UI spec 23); More holds the rest. */
const TABS: NavItem[] = [
  { to: "/", label: "Today", icon: House },
  { to: "/approvals", label: "Approvals", icon: Hand },
  { to: "/tasks", label: "Tasks", icon: ListChecks },
  { to: "/ask", label: "Chat", icon: MessageSquare },
];
const MORE: NavItem[] = [
  { to: "/projects", label: "Projects", icon: FolderOpen },
  ...LIBRARY,
  { to: "/notifications", label: "Notifications", icon: Bell },
  ...FOOTER,
];

/** True while the media query matches; follows resizes and rotation. */
function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return matches;
}

export function Shell() {
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings, retry: false });
  const setup = useQuery({
    queryKey: ["onboarding"],
    queryFn: onboarding.get,
    enabled: settings.isSuccess,
  });
  const path = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const firstRun = setup.data?.firstRun === true;
  // A fresh install starts in onboarding (UI spec 3); an install with data never does.
  useEffect(() => {
    if (firstRun && path !== "/welcome") void navigate({ to: "/welcome", replace: true });
  }, [firstRun, path, navigate]);

  // Pairing a phone is the way in, so it needs no session (docs/PHONE.md).
  if (path === "/pair")
    return (
      <ToastProvider>
        <Outlet />
      </ToastProvider>
    );
  if (settings.error instanceof ApiError && settings.error.status === 401) return <SignedOut />;
  // Onboarding is a centred column without the sidebar.
  if (path === "/welcome")
    return (
      <ToastProvider>
        <Outlet />
      </ToastProvider>
    );
  return (
    <ToastProvider>
      <LiveProvider enabled={settings.isSuccess}>
        <ShellFrame
          engineDown={settings.isError}
          reaching={settings.isPending}
          boundary={
            settings.data
              ? settings.data.localOnly
                ? "local_only"
                : (settings.data.routing?.mode ?? "local_first")
              : undefined
          }
          prefs={settings.data?.notifications}
          retry={() => void settings.refetch()}
          lastSeen={settings.dataUpdatedAt}
          name={setup.data?.name ?? "Rocky"}
          swatch={setup.data?.swatch ?? "periwinkle"}
          userName={setup.data?.userName ?? null}
        />
      </LiveProvider>
    </ToastProvider>
  );
}

function ShellFrame({
  engineDown,
  reaching,
  boundary,
  prefs,
  retry,
  lastSeen,
  name,
  swatch,
  userName,
}: {
  engineDown: boolean;
  reaching: boolean;
  boundary: Boundary | undefined;
  prefs: NotificationPrefs | undefined;
  retry: () => void;
  lastSeen: number;
  name: string;
  swatch: Swatch;
  userName: string | null;
}) {
  const phone = useMedia("(max-width: 599px)");
  const side = useFloatingSidebar();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const pending = useQuery({
    queryKey: ["actions", "draft"],
    queryFn: () => api.actions("draft"),
    enabled: !engineDown,
  });
  const pendingCount = pending.data?.actions.length ?? 0;
  const live = useLive();
  const state = useOverallState(pendingCount);
  // UI spec "Background" state: a calm count in the sidebar, no animation.
  const runningCount = activeRuns(live.runs).length;
  useSystemNotifications(engineDown ? undefined : prefs);

  const badges = (to: NavItem["to"], compact: boolean) => (
    <>
      {to === "/approvals" && pendingCount > 0 && (
        <span className="rk-nav__badge">
          {pendingCount}
          <span className="sr-only"> waiting for you</span>
        </span>
      )}
      {to === "/tasks" && runningCount > 0 && (
        <span className="rk-nav__count">
          {runningCount}
          <span className={compact ? "sr-only" : undefined}> running</span>
        </span>
      )}
    </>
  );

  // --i staggers the links' entrance when the sidebar opens.
  let order = 0;
  const item = ({ to, label, icon: Icon }: NavItem) => (
    <Link
      key={to}
      to={to}
      className="rk-nav"
      activeProps={{ className: "active" }}
      activeOptions={{ exact: to === "/" }}
      style={{ "--i": order++ } as CSSProperties}
    >
      <Icon size={20} strokeWidth={1.5} aria-hidden />
      {label}
      {badges(to, false)}
    </Link>
  );

  const status = (
    <div className="rk-side__status">
      <strong>{name}</strong>
      {state ? <StatusChip state={state} /> : <span className="rk-small rk-muted">At rest</span>}
      <Link to="/ledger">Open the ledger</Link>
      <LocalBadge boundary={boundary} />
    </div>
  );

  const banners = (
    <div className="rk-main__banners">
      {engineDown &&
        (onAnotherDevice() ? (
          <Banner
            tone="error"
            title="Can't reach your computer. It may be asleep."
            actions={
              <Button variant="primary" onClick={retry}>
                Retry
              </Button>
            }
          >
            {lastSeen
              ? `Last synced at ${new Date(lastSeen).toLocaleTimeString()}. What is below is read-only until it is back.`
              : "Wake it, or check that Rocky is running there."}
          </Banner>
        ) : (
          <Banner
            tone="error"
            title="Rocky's engine isn't responding."
            actions={
              <>
                <Button variant="primary" onClick={retry}>
                  Retry
                </Button>
                <span className="rk-small">
                  Start it with <code className="rk-mono">rocky daemon</code>.
                </span>
              </>
            }
          >
            {lastSeen
              ? `Last seen at ${new Date(lastSeen).toLocaleTimeString()}. What is below is read-only until it is back.`
              : "What is below is read-only until it is back."}
          </Banner>
        ))}
      {reaching && onAnotherDevice() && (
        <Banner tone="info" title="Reaching your computer…">
          Rocky runs there; this page shows it once it answers.
        </Banner>
      )}
      {!engineDown && live.stream === "reconnecting" && (
        <Banner tone="info" title="Connection lost. Reconnecting…">
          Missed updates are replayed when it is back.
        </Banner>
      )}
    </div>
  );

  const main = (
    <main id="main" className="rk-main">
      {banners}
      <div className="rk-main__content" inert={engineDown || undefined}>
        {/* Keyed by the top-level section, so switching destinations plays the page entrance. */}
        <div key={section(path)} className="rk-route">
          <Outlet />
        </div>
      </div>
    </main>
  );

  const overlays = (
    <>
      <RecordingPill />
      <CommandPalette toggleSidebar={side.toggle} />
      <GlobalHelpKeys />
      <TaskCreator />
    </>
  );

  if (phone)
    return (
      <div className="rk-shell rk-shell--phone">
        <a href="#main" className="rk-skip">
          Skip to content
        </a>
        <header className="rk-topbar">
          <Pebble state={state} size={32} swatch={swatch} label={name} />
          <strong className="rk-topbar__name">{name}</strong>
          {state && <StatusChip state={state} />}
          <span style={{ flex: 1 }} />
          <LocalBadge boundary={boundary} />
        </header>
        {main}
        <PhoneTabs badges={badges} status={status} userName={userName} />
        {overlays}
      </div>
    );

  return (
    <div className="rk-shell">
      <a href="#main" className="rk-skip">
        Skip to content
      </a>
      <button
        type="button"
        ref={side.handleRef}
        className="rk-edge"
        aria-label="Open sidebar (Ctrl+B)"
        aria-expanded={side.open}
        aria-controls="rk-side"
        {...side.handleProps}
      >
        {pendingCount > 0 && <span className="rk-edge__dot" />}
      </button>
      <nav
        id="rk-side"
        aria-label="Main"
        className="rk-side"
        data-open={side.open}
        ref={side.navRef}
        {...side.navProps}
      >
        <span className="rk-side__pill" ref={side.pillRef} aria-hidden="true" />
        <div className="rk-side__top">
          <Pebble state={state} size={40} swatch={swatch} />
          {status}
        </div>
        {PRIMARY.map(item)}
        <p className="rk-side__group">Library</p>
        {LIBRARY.map(item)}
        <div className="rk-side__foot">
          <NotificationBell rail={false} />
          {FOOTER.map(item)}
          <Link
            to="/profile"
            className="rk-nav"
            activeProps={{ className: "active" }}
            style={{ "--i": order++ } as CSSProperties}
          >
            <Avatar name={userName ?? "You"} size={24} />
            {userName ?? "Profile"}
          </Link>
          <IconButton
            label={`Search and commands (${paletteShortcut})`}
            tipSide="right"
            onClick={openPalette}
          >
            <Search size={20} strokeWidth={1.5} aria-hidden />
          </IconButton>
        </div>
      </nav>
      {overlays}
      {main}
    </div>
  );
}

/** The first path segment: "/projects/p1" and "/projects" share one page entrance. */
function section(path: string): string {
  return path.split("/")[1] ?? "";
}

const OPEN_DELAY = 80; // a pointer passing over the edge on its way elsewhere doesn't open it
const CLOSE_DELAY = 280; // a brief slip off the panel doesn't close it

/**
 * The floating sidebar's state. Hovering the edge "peeks" it (it closes when the pointer
 * leaves); Ctrl+B, a click or tap on the edge, or keyboard focus "holds" it (it closes on Esc,
 * a press outside or a navigation). The pill follows the active link.
 */
function useFloatingSidebar() {
  const [open, setOpen] = useState(false);
  const held = useRef(false);
  const hovering = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const navRef = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const path = useRouterState({ select: (s) => s.location.pathname });

  const show = useCallback((hold: boolean) => {
    clearTimeout(timer.current);
    held.current = held.current || hold;
    setOpen(true);
  }, []);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    held.current = false;
    setOpen(false);
  }, []);
  // A popover opened from the sidebar (the bell) keeps it open while it is up.
  const busy = useCallback(
    () => navRef.current?.querySelector('[aria-expanded="true"]') != null,
    [],
  );
  const maybeHide = useCallback(() => {
    if (held.current || hovering.current || busy()) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(hide, CLOSE_DELAY);
  }, [hide, busy]);
  // Opened from the keyboard or a click: focus the first link once the open state is painted.
  const [focusWanted, setFocusWanted] = useState(0);
  const focusFirst = useCallback(() => setFocusWanted((n) => n + 1), []);
  useEffect(() => {
    if (!focusWanted || !open) return;
    // The visibility flip can trail the commit by a frame (reduced motion shortens, not removes,
    // transitions), so retry for a few frames until the link takes focus.
    let id = 0;
    let tries = 0;
    const attempt = () => {
      const el = navRef.current?.querySelector<HTMLElement>(".rk-nav");
      el?.focus({ preventScroll: true });
      if (el && document.activeElement !== el && ++tries < 10) id = requestAnimationFrame(attempt);
    };
    id = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(id);
  }, [focusWanted, open]);
  const toggle = useCallback(() => {
    if (open) hide();
    else {
      show(true);
      focusFirst();
    }
  }, [open, hide, show, focusFirst]);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  // While open: Esc closes (focus returns to the edge handle); a press outside closes.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || busy()) return;
      const inside = navRef.current?.contains(document.activeElement) ?? false;
      hide();
      if (inside) handleRef.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (navRef.current?.contains(t) || handleRef.current?.contains(t) || busy()) return;
      hide();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open, hide, busy]);

  // When the bell's popover closes and the pointer has gone, close too ("toggle" doesn't bubble).
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === "closed") maybeHide();
    };
    nav.addEventListener("toggle", onToggle, true);
    return () => nav.removeEventListener("toggle", onToggle, true);
  }, [maybeHide]);

  // A held sidebar closes after a navigation; a peeked one stays while the pointer is on it,
  // so the pill can be seen sliding to the new page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on navigation only
  useEffect(() => {
    if (held.current) hide();
  }, [path]);

  // The pill slides to the active link; the first placement jumps without animating.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure on navigation
  useLayoutEffect(() => {
    const nav = navRef.current;
    const pill = pillRef.current;
    if (!nav || !pill) return;
    const place = () => {
      const a = nav.querySelector<HTMLElement>(".rk-nav.active");
      if (!a) {
        pill.dataset.shown = "false";
        return;
      }
      const jump = pill.dataset.shown !== "true";
      if (jump) pill.style.transition = "none";
      pill.dataset.shown = "true";
      // Links in the footer sit in their own positioned box, so measure against the nav itself.
      // Rects include the open/close transform; k undoes its scale.
      const n = nav.getBoundingClientRect();
      const r = a.getBoundingClientRect();
      const k = n.width / nav.offsetWidth || 1;
      const x = (r.left - n.left) / k - nav.clientLeft;
      const y = (r.top - n.top) / k - nav.clientTop + nav.scrollTop;
      pill.style.width = `${r.width / k}px`;
      pill.style.height = `${r.height / k}px`;
      pill.style.transform = `translate(${x}px, ${y}px)`;
      if (jump) {
        void pill.offsetHeight; // commit the jump before transitions return
        pill.style.transition = "";
      }
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [path]);

  const mouse = (e: ReactPointerEvent) => e.pointerType !== "touch";
  return {
    open,
    toggle,
    navRef,
    handleRef,
    pillRef,
    handleProps: {
      onPointerEnter: (e: ReactPointerEvent) => {
        if (!mouse(e)) return;
        hovering.current = true;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => show(false), OPEN_DELAY);
      },
      onPointerLeave: (e: ReactPointerEvent) => {
        if (!mouse(e)) return;
        hovering.current = false;
        if (!open) clearTimeout(timer.current);
      },
      onClick: () => {
        show(true);
        focusFirst();
      },
    },
    navProps: {
      onPointerEnter: (e: ReactPointerEvent) => {
        if (!mouse(e)) return;
        hovering.current = true;
        clearTimeout(timer.current);
      },
      onPointerLeave: (e: ReactPointerEvent) => {
        if (!mouse(e)) return;
        hovering.current = false;
        // Keyboard focus inside keeps it open; focus left by a mouse click doesn't.
        if (navRef.current?.matches(":has(:focus-visible)")) return;
        maybeHide();
      },
      onFocus: (e: FocusEvent) => {
        if ((e.target as HTMLElement).matches(":focus-visible")) show(true);
      },
      onBlur: (e: FocusEvent) => {
        const next = e.relatedTarget as Node | null;
        if (!next || navRef.current?.contains(next) || handleRef.current?.contains(next)) return;
        if (held.current) hide();
      },
    },
  };
}

/** Bottom tab bar and the More sheet (UI spec 23). */
function PhoneTabs({
  badges,
  status,
  userName,
}: {
  badges: (to: NavItem["to"], compact: boolean) => ReactNode;
  status: ReactNode;
  userName: string | null;
}) {
  const [more, setMore] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const unread = useNotifications("all", 10).data?.unread ?? 0;
  // Following a link in the sheet closes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on navigation only
  useEffect(() => setMore(false), [path]);
  const inMore =
    MORE.some((m) => path === m.to || path.startsWith(`${m.to}/`)) || path === "/profile";
  return (
    <>
      <nav aria-label="Main" className="rk-tabbar">
        {TABS.map(({ to, label, icon: Icon }) => (
          <Link
            key={to}
            to={to}
            className="rk-tabbar__item"
            activeProps={{ className: "active" }}
            activeOptions={{ exact: to === "/" }}
          >
            <Icon size={24} strokeWidth={1.5} aria-hidden />
            <span>{label}</span>
            {badges(to, true)}
          </Link>
        ))}
        <button
          type="button"
          className={`rk-tabbar__item${inMore ? " active" : ""}`}
          aria-expanded={more}
          aria-haspopup="dialog"
          onClick={() => setMore(true)}
        >
          <Ellipsis size={24} strokeWidth={1.5} aria-hidden />
          <span>More</span>
          {unread > 0 && (
            <span className="rk-nav__badge">
              {unread}
              <span className="sr-only"> unread notifications</span>
            </span>
          )}
        </button>
      </nav>
      <Drawer open={more} onClose={() => setMore(false)} title="More">
        <div className="rk-more">
          {status}
          <ul className="rk-more__list">
            {MORE.map(({ to, label, icon: Icon }) => (
              <li key={to}>
                <Link to={to} className="rk-nav" activeProps={{ className: "active" }}>
                  <Icon size={20} strokeWidth={1.5} aria-hidden />
                  {label}
                  {to === "/notifications" && unread > 0 && (
                    <span className="rk-nav__badge">
                      {unread}
                      <span className="sr-only"> unread</span>
                    </span>
                  )}
                </Link>
              </li>
            ))}
            <li>
              <Link to="/profile" className="rk-nav" activeProps={{ className: "active" }}>
                <Avatar name={userName ?? "You"} size={24} />
                {userName ?? "Profile"}
              </Link>
            </li>
            <li>
              <button
                type="button"
                className="rk-nav"
                onClick={() => {
                  setMore(false);
                  openPalette();
                }}
              >
                <Search size={20} strokeWidth={1.5} aria-hidden />
                Search and commands
              </button>
            </li>
          </ul>
        </div>
      </Drawer>
    </>
  );
}

function SignedOut() {
  if (onAnotherDevice())
    return (
      <main className="rk-page" style={{ maxWidth: 480, paddingTop: 96 }}>
        <h1 className="rk-title">Pair this phone first</h1>
        <p>
          This phone isn't paired with Rocky yet, or it was signed out. Make a pairing code on your
          computer, in Settings › Phone and devices.
        </p>
        <Link to="/pair" className="rk-button rk-button--primary">
          Pair this phone
        </Link>
      </main>
    );
  return (
    <main className="rk-page" style={{ maxWidth: 480, paddingTop: 96 }}>
      <h1 className="rk-title">Open Rocky from the terminal</h1>
      <p>
        This browser has no session. In a terminal, run <code className="rk-mono">rocky open</code>{" "}
        and open the link it prints.
      </p>
    </main>
  );
}

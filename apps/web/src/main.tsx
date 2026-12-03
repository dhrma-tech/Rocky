import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  RouterProvider,
  redirect,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApprovalsPage } from "./routes/ApprovalsPage.tsx";
import { AskPage } from "./routes/AskPage.tsx";
import { CommitmentsPage } from "./routes/CommitmentsPage.tsx";
import { MeetingDetailPage } from "./routes/MeetingDetailPage.tsx";
import { MeetingsPage } from "./routes/MeetingsPage.tsx";
import { NotebooksPage } from "./routes/NotebooksPage.tsx";
import { TodayPage } from "./routes/TodayPage.tsx";
import { Shell } from "./Shell.tsx";
// Self-hosted fonts (no runtime third-party request). Latin subsets cover the UI strings.
import "@fontsource-variable/inter/wght.css";
import "@fontsource/instrument-serif/latin-400.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "./styles/app.css";
import { applyTheme } from "./theme.ts";

applyTheme();

const rootRoute = createRootRoute({ component: Shell });
// Less-used screens (lazyRouteComponent) load on first visit, keeping the first download small.
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: TodayPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/approvals", component: ApprovalsPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/welcome",
    component: lazyRouteComponent(() => import("./routes/OnboardingPage.tsx"), "OnboardingPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects",
    component: lazyRouteComponent(() => import("./routes/ProjectsPage.tsx"), "ProjectsPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$id",
    component: lazyRouteComponent(() => import("./routes/ProjectsPage.tsx"), "ProjectPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/memory",
    component: lazyRouteComponent(() => import("./routes/MemoryPage.tsx"), "MemoryPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tasks",
    component: lazyRouteComponent(() => import("./routes/TasksPage.tsx"), "TasksPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ledger",
    component: lazyRouteComponent(() => import("./routes/LedgerPage.tsx"), "LedgerPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/runs/$id",
    component: lazyRouteComponent(() => import("./routes/RunPage.tsx"), "RunPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/ask",
    component: AskPage,
    // q: ask on arrival; c: reopen a conversation; project: scope the chat to a project.
    validateSearch: (s: Record<string, unknown>): { q?: string; c?: string; project?: string } => ({
      ...(typeof s.q === "string" && s.q.trim() ? { q: s.q.slice(0, 4000) } : {}),
      ...(typeof s.c === "string" && /^[0-9A-Z]{26}$/.test(s.c) ? { c: s.c } : {}),
      ...(typeof s.project === "string" && s.project.length <= 40 ? { project: s.project } : {}),
    }),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/files",
    component: lazyRouteComponent(() => import("./routes/FilesPage.tsx"), "FilesPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/web",
    component: lazyRouteComponent(() => import("./routes/WebPage.tsx"), "WebPage"),
    // s: the snapshot to show (a ULID).
    validateSearch: (s: Record<string, unknown>): { s?: string } =>
      typeof s.s === "string" && /^[0-9A-Z]{26}$/.test(s.s) ? { s: s.s } : {},
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/profile",
    component: lazyRouteComponent(() => import("./routes/ProfilePage.tsx"), "ProfilePage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/pair",
    component: lazyRouteComponent(() => import("./routes/PairPage.tsx"), "PairPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/notifications",
    component: lazyRouteComponent(
      () => import("./routes/NotificationsPage.tsx"),
      "NotificationsPage",
    ),
    validateSearch: (s: Record<string, unknown>): { tab?: string } =>
      typeof s.tab === "string" && /^[a-z_]{1,20}$/.test(s.tab) ? { tab: s.tab } : {},
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/help",
    component: lazyRouteComponent(() => import("./routes/HelpPage.tsx"), "HelpPage"),
    // a: an article id, so error states can deep-link to the exact article.
    validateSearch: (s: Record<string, unknown>): { a?: string } =>
      typeof s.a === "string" && /^[a-z-]{1,40}$/.test(s.a) ? { a: s.a } : {},
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tasks/history",
    component: lazyRouteComponent(() => import("./routes/HistoryPage.tsx"), "HistoryPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/tasks/background",
    component: lazyRouteComponent(() => import("./routes/BackgroundPage.tsx"), "BackgroundPage"),
  }),
  // Routines live under Tasks > Background (UI spec 11).
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/routines",
    beforeLoad: () => {
      throw redirect({ to: "/tasks/background" });
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/notebooks",
    component: NotebooksPage,
    // new=course: open "New notebook" on arrival (the study path from onboarding, M6).
    validateSearch: (s: Record<string, unknown>): { new?: "course" } =>
      s.new === "course" ? { new: "course" } : {},
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/notebooks/$id",
    component: lazyRouteComponent(
      () => import("./routes/NotebookDetailPage.tsx"),
      "NotebookDetailPage",
    ),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/study",
    component: lazyRouteComponent(() => import("./routes/StudyPage.tsx"), "StudyPage"),
    validateSearch: (s: Record<string, unknown>): { notebook?: string } =>
      typeof s.notebook === "string" && s.notebook ? { notebook: s.notebook } : {},
  }),
  createRoute({ getParentRoute: () => rootRoute, path: "/meetings", component: MeetingsPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/meetings/$id",
    component: MeetingDetailPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/commitments",
    component: CommitmentsPage,
  }),
  // The old Actions page became Approvals (UI spec 17) and the ledger.
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/actions",
    beforeLoad: () => {
      throw redirect({ to: "/approvals" });
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/connectors",
    component: lazyRouteComponent(() => import("./routes/ConnectorsPage.tsx"), "ConnectorsPage"),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    component: lazyRouteComponent(() => import("./routes/SettingsPage.tsx"), "SettingsPage"),
    validateSearch: (s: Record<string, unknown>): { section?: string } =>
      typeof s.section === "string" && /^[a-z]{1,20}$/.test(s.section)
        ? { section: s.section }
        : {},
  }),
]);
const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: false } },
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );

// The installed phone app (roadmap A3): a service worker only in the production build and only
// over HTTPS, which is how a phone reaches Rocky (docs/PHONE.md). On this computer (http on
// 127.0.0.1, or the desktop app) there is nothing to install, so none is registered.
if (import.meta.env.PROD && location.protocol === "https:" && "serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(() => {});

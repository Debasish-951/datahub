import { useEffect, useRef, lazy, Suspense } from "react";
import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { QueryCache, MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { reportForbidden, wasProjectDeletedHere } from "@/lib/session-events";
import { Loader2 } from "lucide-react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as SonnerToaster } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import Layout from "@/components/Layout";
import { UserProvider } from "@/contexts/UserContext";
import { Protected } from "@/components/RouteGuard";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import NotFound from "@/modules/media/not-found";
import Login from "@/modules/auth/Login";
import Activate from "@/modules/auth/Activate";
import ResetPassword from "@/modules/auth/ResetPassword";
import Home from "@/modules/home/Home";
import { FEATURES, type FeatureKey } from "@/lib/features";

/**
 * Route-level code splitting.
 *
 * The whole app used to ship as one ~2.7MB chunk, so a plant-floor terminal
 * downloaded the AI Copilot, the payload simulator, html2canvas and every chart
 * type before it could paint the login screen. Each page below is now its own
 * chunk, fetched when its route is first opened.
 *
 * Home, the auth screens and NotFound stay eager on purpose: they are the
 * first thing rendered after sign-in or the thing rendered when nothing else
 * matches, so lazy-loading them would only add a spinner to the critical path.
 *
 * `Home` picks between Projects, the banded Overview and the original Dashboard
 * from a per-browser preference.
 */
const AICopilot = lazy(() => import("@/modules/ai/AICopilot"));
const AiReports = lazy(() => import("@/modules/ai/aiReport/AiReportsPage"));
const ActivityLog = lazy(() => import("@/modules/audit/ActivityLog"));
const AlarmHistory = lazy(() => import("@/modules/alarms/AlarmHistory"));
const AlarmRules = lazy(() => import("@/modules/alarms/AlarmRules"));
const Alarms = lazy(() => import("@/modules/alarms/Alarms"));
// Integration Hub screens: each shows the original page as its first tab (or alone with VITE_CLASSIC_INTEGRATION_HUB=true).
const ApiClients = lazy(() => import("@/modules/integrations/ApiClientsHub"));
const AssetDetails = lazy(() => import("@/modules/assets/AssetDetails"));
const AssetManagement = lazy(() => import("@/modules/assets/AssetManagement"));
const SectionPlaceholder = lazy(() => import("@/modules/media/SectionPlaceholder"));
const AssetTemplateDetails = lazy(() => import("@/modules/assets/AssetTemplateDetails"));
const AssetTemplates = lazy(() => import("@/modules/assets/AssetTemplates"));
const Assets = lazy(() => import("@/modules/assets/Assets"));
const Brokers = lazy(() => import("@/modules/brokers/Brokers"));
const DashboardTemplates = lazy(() => import("@/modules/visualization/DashboardTemplates"));
const DataCollectorPage = lazy(() => import("@/modules/integrations/DataCollectorPanel").then((m) => ({ default: m.DataCollectorPage })));
const DataExplorerHome = lazy(() => import("@/modules/visualization/DataExplorerHome"));
const DataManagement = lazy(() => import("@/modules/data-management/DataManagement"));
const Destinations = lazy(() => import("@/modules/integrations/DestinationsHub"));
const FlowBuilderPage = lazy(() => import("@/modules/integrations/DataCollectorPanel").then((m) => ({ default: m.FlowBuilderPage })));
const HierarchyGenerator = lazy(() => import("@/modules/assets/HierarchyGenerator"));
const IngestSimulator = lazy(() => import("@/modules/alarms/IngestSimulator"));
const IntegrationGuide = lazy(() => import("@/modules/integrations/GuideHub"));
const IntegrationHub = lazy(() => import("@/modules/integrations/ConnectionsHub"));
const LiveFeed = lazy(() => import("@/modules/live-feed/LiveFeed"));
const LiveTwin = lazy(() => import("@/modules/twins/LiveTwin"));
const MediaLibrary = lazy(() => import("@/modules/media/MediaLibrary"));
const NotificationGroups = lazy(() => import("@/modules/alarms/NotificationGroups"));
const Reports = lazy(() => import("@/modules/ai/Reports"));
const SecurityCenter = lazy(() => import("@/modules/auth/SecurityCenter"));
const Settings = lazy(() => import("@/modules/auth/Settings"));
const Users = lazy(() => import("@/modules/auth/Users"));
const Visualization = lazy(() => import("@/modules/visualization/Visualization"));

import { ProjectProvider, useProject, LAST_PROJECT_KEY } from "@/contexts/ProjectContext";
import { Button } from "@/components/ui/button";
import { opaqueLocationHook } from "@/lib/opaqueLocation";
import { encodePath } from "@/lib/routeSlugs";

/**
 * The deployment's own base path (`/` in dev, a subpath behind nginx if
 * configured). Needed wherever a link has to escape the nested project router
 * with `~`, because `~` drops EVERY base — including this one.
 */
const APP_BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/**
 * A 403 from the generated client may mean the session payload is stale (a
 * forced password change, a role or project change). Hand its code to
 * UserProvider, which re-reads /auth/session. apiFetch does the same.
 */
function forbiddenCode(error: unknown): void {
  const e = error as { status?: number; data?: { code?: unknown } | null } | null;
  if (e?.status !== 403) return;
  reportForbidden(typeof e.data?.code === "string" ? e.data.code : null);
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: forbiddenCode }),
  mutationCache: new MutationCache({ onError: forbiddenCode }),
  defaultOptions: {
    queries: {
      // 401/403 are terminal — retrying a permission failure just delays the
      // redirect and doubles the noise in the security event log.
      retry: (failureCount, error) => {
        const status = (error as { status?: number } | null)?.status;
        if (status === 401 || status === 403) return false;
        return failureCount < 1;
      },
      staleTime: 10_000,
    },
  },
});

/**
 * Route table.
 *
 * Every authenticated route is wrapped in <Protected>, and routes that belong
 * to a controlled module declare it, so a user who types the URL directly gets
 * the same answer as one who uses the nav. The API enforces the same rules —
 * this layer exists so the UI is coherent, not so it is secure.
 *
 * A route may also name a feature switch. A route whose switch is off is not
 * registered at all, so the URL falls through to NotFound rather than rendering
 * a page that is meant to be unavailable.
 */
const ROUTES: {
  path: string;
  component: React.ComponentType;
  module?: string;
  feature?: FeatureKey;
}[] = [
  { path: "/",                     component: Home,                 module: "dashboard" },
  { path: "/asset-management",     component: AssetManagement,      module: "assets" },
  // Empty main window for a sidebar group header; shows no data.
  { path: "/section/:key",         component: SectionPlaceholder },
  { path: "/hierarchy-generator",  component: HierarchyGenerator,   module: "assets", feature: "hierarchyGenerator" },
  { path: "/assets",               component: Assets,               module: "assets" },
  { path: "/assets/:id",           component: AssetDetails,         module: "assets" },
  { path: "/asset-templates",      component: AssetTemplates,       module: "assets" },
  { path: "/asset-templates/:id",  component: AssetTemplateDetails, module: "assets" },
  { path: "/media-library",        component: MediaLibrary,         module: "assets" },
  { path: "/alarms",               component: Alarms,               module: "alarms" },
  { path: "/alarm-history",        component: AlarmHistory,         module: "alarms" },
  { path: "/alarm-rules",          component: AlarmRules,           module: "alarms" },
  { path: "/notification-groups",  component: NotificationGroups,   module: "alarms", feature: "notificationChannels" },
  { path: "/users",                component: Users,                module: "users" },
  { path: "/security",             component: SecurityCenter,       module: "security" },
  { path: "/brokers",              component: Brokers,              module: "brokers" },
  { path: "/destinations",         component: Destinations,         module: "brokers" },
  { path: "/integrations",         component: IntegrationHub,       module: "brokers" },
  { path: "/data-collector",       component: DataCollectorPage,    module: "brokers", feature: "dataCollector" },
  { path: "/flow-builder",         component: FlowBuilderPage,      module: "brokers", feature: "flowBuilder" },
  { path: "/integration-guide",    component: IntegrationGuide },
  { path: "/simulator",            component: IngestSimulator,      module: "brokers", feature: "payloadSimulator" },
  { path: "/api-clients",          component: ApiClients,           module: "api_clients" },
  { path: "/data-explorer",        component: DataExplorerHome,     module: "explorer" },
  { path: "/ai-copilot",           component: AICopilot,            module: "ai_advisor" },
  { path: "/ai-reports",           component: AiReports,            module: "ai_advisor" },
  { path: "/activity-log",         component: ActivityLog,          module: "activity_log" },
  { path: "/data-management",      component: DataManagement,       module: "data_management" },
  { path: "/reports",              component: Reports,              module: "reports" },
  { path: "/visualization",        component: Visualization,        module: "visualization" },
  { path: "/live-twin",            component: LiveTwin,             module: "live_twin" },
  { path: "/dashboard-templates",  component: DashboardTemplates,   module: "visualization" },
  { path: "/live",                 component: LiveFeed,             module: "live" },
  // Personal preferences — available to anyone signed in.
  { path: "/settings",             component: Settings },
];

/**
 * Rewrites an arriving readable URL into its opaque form.
 *
 * Readable paths stay valid forever — an old bookmark, a link in a support
 * ticket, or a URL typed from the docs must still open the right page. But once
 * it has opened, leaving `/p/<id>/alarm-rules` in the address bar would defeat
 * the point, so it is replaced (not pushed — the readable form should not
 * become a back-button step).
 *
 * Query and fragment are carried over explicitly: history.replaceState is given
 * a whole URL, so anything omitted here is dropped.
 */
function OpaqueUrlNormaliser() {
  const [location, navigate] = useLocation();

  useEffect(() => {
    if (!FEATURES.opaqueRoutes) return;
    const shown = window.location.pathname;
    if (encodePath(shown) === shown) return;
    navigate(location + window.location.search + window.location.hash, { replace: true });
  }, [location, navigate]);

  return null;
}

/** The signed-in application: sidebar plus the route table above. */
function WorkspaceShell() {
  const [location] = useLocation();
  return (
    <Layout>
      <OpaqueUrlNormaliser />
      {/* A page that throws, or a lazy chunk missing after a deploy, is caught
          here, inside Layout, so the sidebar survives and the user can go
          elsewhere. Changing route clears it. The root boundary in main.tsx
          stays as the last resort. */}
      <ErrorBoundary scope="page" resetKey={location}>
      {/* Every page below the Dashboard is a lazy chunk, so the first visit to a
          route needs somewhere to wait. The boundary sits INSIDE Layout on
          purpose: the sidebar and top bar stay on screen while the page loads,
          rather than the whole shell blinking out and back. */}
      <Suspense fallback={<PageSpinner />}>
        <Switch>
          {ROUTES
            .filter(({ feature }) => !feature || FEATURES[feature])
            .map(({ path, component: Component, module }) => (
            <Route key={path} path={path}>
              <Protected module={module}>
                <Component />
              </Protected>
            </Route>
          ))}
          <Route component={NotFound} />
        </Switch>
      </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}

/**
 * Waiting state for a lazy page chunk. Sized to the content area, not the
 * viewport — the shell around it is already on screen.
 */
function PageSpinner() {
  return (
    <div className="flex h-full min-h-[50vh] w-full items-center justify-center">
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
    </div>
  );
}

function Splash({ label }: { label: string }) {
  return (
    <div className="flex min-h-screen w-full items-center justify-center">
      <div className="flex items-center gap-3 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
        <span className="text-sm">{label}</span>
      </div>
    </div>
  );
}

/**
 * A project workspace: everything under `/p/<projectId>/…`.
 *
 * The nested <Router base> is what keeps this from being a rewrite of every
 * page. Inside it wouter reports and accepts paths RELATIVE to the prefix, so a
 * page that already says `navigate("/assets")` or `<Link href="/alarms">` keeps
 * working untouched and simply resolves inside the open project. The route
 * table above needs no project-aware duplicates either.
 *
 * <Protected> sits OUTSIDE the nested router deliberately: it redirects to
 * /login, which is an app-root route. Inside the nested router that target would
 * be rewritten to /p/<id>/login and 404.
 */
function ProjectWorkspace({ projectId }: { projectId: string }) {
  return (
    <Protected>
      <ProjectProvider projectId={projectId}>
        <WouterRouter base={`/p/${projectId}`}>
          <ProjectGate />
        </WouterRouter>
      </ProjectProvider>
    </Protected>
  );
}

/**
 * Refuses to render a project the user cannot open.
 *
 * A link to a deleted project — or to one the recipient is not assigned to,
 * which is the normal outcome of pasting a link to a colleague — must say so.
 * Silently swapping in a different project would be worse than an error: the
 * page would look right while showing another plant's data.
 */
function ProjectGate() {
  const { currentProject, currentProjectId, projects, loaded, canListProjects } = useProject();
  const [location, navigate] = useLocation();

  /**
   * The last project id that actually resolved.
   *
   * This separates the two ways `currentProject` can be null, which look
   * identical here but must not be treated the same:
   *
   *   never resolved  → the id was pasted, mistyped, or belongs to someone
   *                     else's plant. Refuse it. Silently opening a DIFFERENT
   *                     project would show another plant's data under a URL
   *                     that looks correct.
   *   resolved, then  → the project was deleted while the user was working in
   *   disappeared       it — almost always because they just deleted that root
   *                     asset themselves. Nothing is ambiguous and nothing is
   *                     being substituted behind their back, so stranding them
   *                     on an error wall is purely an obstacle.
   *
   * Comparing the ID rather than keeping a boolean is what makes the second
   * case safe: a boolean would stay true after the user edits the URL to some
   * OTHER project's id, and we would bounce them into a project they did not
   * ask for instead of refusing an id they cannot open.
   */
  const lastResolvedId = useRef<string | null>(null);
  if (currentProject) lastResolvedId.current = currentProject.id;
  // Only a delete made from THIS tab counts. A project that resolved and then
  // disappeared for any other reason — access withdrawn (picked up when the
  // session is re-read), or deleted by someone else — gets the "Project
  // unavailable" wall below instead of a silent switch to another project.
  const vanished = !currentProject
    && currentProjectId !== null
    && lastResolvedId.current === currentProjectId
    && wasProjectDeletedHere(currentProjectId);

  // Carry the user to another project on the SAME page. `location` is relative
  // to the `/p/<id>` base, so deleting a root asset from /assets lands back on
  // /assets — the page they were already on, minus the asset.
  useEffect(() => {
    if (!loaded || !vanished || projects.length === 0) return;
    navigate(`~${APP_BASE}/p/${projects[0].id}${location}`, { replace: true });
  }, [loaded, vanished, projects, location, navigate]);

  // If the installation has no projects at all (fresh database or all projects
  // deleted) and the user landed on a stale `/p/<id>/...` URL (bookmark, old
  // tab, or `?next=` after login), leave the dead `/p/<id>` prefix so the app
  // renders unprefixed and the user can log in and create their first project.
  useEffect(() => {
    if (!loaded || !canListProjects || currentProject || projects.length > 0) return;
    try {
      if (currentProjectId && window.localStorage.getItem(LAST_PROJECT_KEY) === currentProjectId) {
        window.localStorage.removeItem(LAST_PROJECT_KEY);
      }
    } catch { /* storage unavailable */ }
    const targetPath = location && location !== "/" ? location : "/";
    navigate(`~${APP_BASE}${targetPath}`, { replace: true });
  }, [loaded, canListProjects, currentProject, currentProjectId, projects.length, location, navigate]);

  if (!loaded) return <Splash label="Opening project…" />;

  // The project list is unreadable for this user (no `assets` grant), so there
  // is nothing to check the prefix against. Render the app rather than refuse
  // it — the API still enforces what each page may load.
  if (!canListProjects) return <WorkspaceShell />;

  if (!currentProject) {
    // Deleted out from under us, with somewhere to go — the effect above is
    // already moving; showing the wall for that frame would flash an error for
    // what is a successful delete.
    if (vanished && projects.length > 0) return <Splash label="Returning…" />;

    // Deleted, and it was the last project. Keep rendering the page they are on.
    // Routes still match against the now-dead prefix, so Assets shows an empty
    // tree with its Create Asset button — which is the useful next step, and a
    // far better end state than an error page with no way forward.
    if (vanished) return <WorkspaceShell />;

    // No projects exist in the system yet — the effect above redirects off the
    // dead `/p/<id>` prefix into the unprefixed workspace so we don't strand
    // the user on an error wall.
    if (projects.length === 0) return <Splash label="Opening workspace…" />;

    return (
      <div className="flex min-h-screen w-full items-center justify-center p-6">
        <div className="max-w-md text-center">
          <h1 className="text-xl font-semibold">Project unavailable</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            This project does not exist, or it has not been assigned to your
            account. Ask an administrator if you need access to it.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            {projects.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                // `~` escapes the project base, so this leaves the dead prefix
                // instead of appending to it. APP_BASE goes back on by hand.
                onClick={() => navigate(`~${APP_BASE}/p/${projects[0].id}`)}
              >
                Open {projects[0].name}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(`~${APP_BASE}/`)}
            >
              Go to Home
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return <WorkspaceShell />;
}

/**
 * Entry point for any signed-in URL with no `/p/<id>` prefix.
 *
 * Two jobs. It keeps every pre-existing link working — `/alarm-rules` from an
 * old bookmark, an email, or the docs resolves to the last project the user had
 * open, rather than 404ing. The bare `/` stays here: it is Home, the project list
 * shown after login.
 *
 * An installation with no projects yet renders unscoped, so a brand-new
 * deployment is still usable: you cannot pick a project before creating the
 * first asset, and a redirect loop would be the only alternative.
 */
function ProjectEntry() {
  const { projects, loaded, canListProjects } = useProject();
  const [location, navigate] = useLocation();

  useEffect(() => {
    if (!loaded || projects.length === 0 || location === "/") return;
    const remembered = window.localStorage.getItem(LAST_PROJECT_KEY);
    const target = projects.find((p) => p.id === remembered) ?? projects[0];
    // Carry the whole address across, so a deep link keeps its query and hash.
    navigate(`/p/${target.id}${location}${window.location.search}${window.location.hash}`, {
      replace: true,
    });
  }, [loaded, projects, location, navigate]);

  if (!loaded) return <Splash label="Loading projects…" />;
  // No projects to scope to — a fresh installation, or a user who cannot read
  // the asset list. Either way the app runs unprefixed rather than blocking.
  if (!canListProjects || projects.length === 0 || location === "/") return <WorkspaceShell />;
  return <Splash label="Opening project…" />;
}

function AppRouter() {
  return (
    <Switch>
      {/* Public routes — outside the app Layout (no sidebar) and outside
          <Protected>, since by definition the user has no session yet. */}
      <Route path="/login" component={Login} />
      <Route path="/activate" component={Activate} />
      <Route path="/reset-password" component={ResetPassword} />

      {/* Project-scoped: /p/<projectId>/<anything>, and the bare prefix. */}
      <Route path="/p/:projectId/*?">
        {(params) => <ProjectWorkspace projectId={params.projectId as string} />}
      </Route>

      <Route>
        <Protected>
          <ProjectProvider projectId={null}>
            <ProjectEntry />
          </ProjectProvider>
        </Protected>
      </Route>
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <UserProvider>
        <TooltipProvider>
          {/* `hook` is what puts opaque tokens in the address bar. It is set
              once here and inherited by the nested per-project router, since
              wouter resolves options as `props[k] ?? parent[k]`. Omitted when
              the switch is off, which falls back to wouter's own browser hook
              and readable URLs. */}
          <WouterRouter
            base={APP_BASE}
            hook={FEATURES.opaqueRoutes ? opaqueLocationHook : undefined}
          >
            <AppRouter />
          </WouterRouter>
          <Toaster />
          <SonnerToaster position="top-right" richColors={false} closeButton />
        </TooltipProvider>
      </UserProvider>
    </QueryClientProvider>
  );
}

export default App;

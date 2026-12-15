import type { ComponentType } from "react";
import { lazyPage } from "@/components/page-loader";

// Each page is its own chunk, fetched on first visit; main.tsx renders it inside PageLoader.
const AdminAuditPage = lazyPage(() => import("@/pages/admin/audit"));
const AdminProjectsPage = lazyPage(() => import("@/pages/admin/projects"));
const AdminUsersPage = lazyPage(() => import("@/pages/admin/users"));
const DevicePage = lazyPage(() => import("@/pages/device"));
const HomePage = lazyPage(() => import("@/pages/home"));
const InvitePage = lazyPage(() => import("@/pages/invite"));
const OAuthConsentPage = lazyPage(() => import("@/pages/oauth/consent"));
const OAuthProjectPage = lazyPage(() => import("@/pages/oauth/project"));
const ProfilePage = lazyPage(() => import("@/pages/profile"));
const ActivityPage = lazyPage(() => import("@/pages/project/activity"));
const ProjectAdminPage = lazyPage(() => import("@/pages/project/admin"));
const AnalyticsPage = lazyPage(() => import("@/pages/project/analytics"));
const MemoriesPage = lazyPage(() => import("@/pages/project/memories"));
const OverviewPage = lazyPage(() => import("@/pages/project/overview"));
const SavingsPage = lazyPage(() => import("@/pages/project/savings"));
const SearchPage = lazyPage(() => import("@/pages/project/search"));
const SessionsPage = lazyPage(() => import("@/pages/project/sessions"));
const SessionPage = lazyPage(() => import("@/pages/project/sessions/session"));
const SettingsPage = lazyPage(() => import("@/pages/project/settings"));
const SourcePage = lazyPage(() => import("@/pages/project/sources/source"));
const ProjectsPage = lazyPage(() => import("@/pages/projects"));
const SignInPage = lazyPage(() => import("@/pages/sign-in"));
const SignUpPage = lazyPage(() => import("@/pages/sign-up"));
const WorkspacePage = lazyPage(() => import("@/pages/workspace"));

/**
 * guest: signed-out only (signed-in users go home). any: both. user: needs a session, else /sign-in?next=.
 * superadmin: also needs the platform role; everyone else sees the console's not-found page.
 */
export type Access = "guest" | "any" | "user" | "superadmin";

/**
 * layout: pages inside the app shell (sidebar and breadcrumb). "project" and "admin" add their heading and scope;
 * pages without one (sign-in, invite) render on their own.
 * title and parent build the breadcrumb: parent is the path pattern of the crumb before this one.
 */
export type Route =
  | { path: string; page: ComponentType<any>; access: Access; layout?: "shell" | "project" | "admin"; title?: string; parent?: string }
  | { path: string; redirect: (params: Record<string, string>) => string };

const project = (slug: string, page: string) => `/projects/${encodeURIComponent(slug)}/${page}`;

// Every path here also needs the HTML shell from src/worker/routes/pages.tsx so deep links and reloads work.
export const routes: Route[] = [
  { path: "/", page: HomePage, access: "user" },
  { path: "/sign-in", page: SignInPage, access: "guest" },
  { path: "/sign-up", page: SignUpPage, access: "guest" },
  { path: "/invite/:id", page: InvitePage, access: "any" },
  { path: "/device", page: DevicePage, access: "any" },
  // Remote MCP sign-in (better-auth's mcp plugin): pick the project, then approve the client.
  { path: "/oauth/project", page: OAuthProjectPage, access: "user" },
  { path: "/oauth/consent", page: OAuthConsentPage, access: "user" },
  { path: "/profile", page: ProfilePage, access: "user", layout: "shell", title: "Profile" },
  { path: "/projects", page: ProjectsPage, access: "user", layout: "shell", title: "Projects" },
  { path: "/workspaces", redirect: () => "/projects" },
  { path: "/workspaces/:id", page: WorkspacePage, access: "user", layout: "shell", title: "Workspace", parent: "/projects" },
  { path: "/projects/:slug", redirect: ({ slug }) => project(slug!, "overview") },
  { path: "/projects/:slug/overview", page: OverviewPage, access: "user", layout: "project", title: "Overview" },
  { path: "/projects/:slug/analytics", page: AnalyticsPage, access: "user", layout: "project", title: "Analytics" },
  { path: "/projects/:slug/savings", page: SavingsPage, access: "user", layout: "project", title: "Savings" },
  { path: "/projects/:slug/memories", page: MemoriesPage, access: "user", layout: "project", title: "Memory" },
  { path: "/projects/:slug/search", page: SearchPage, access: "user", layout: "project", title: "Search" },
  { path: "/projects/:slug/sources", redirect: ({ slug }) => project(slug!, "search") },
  { path: "/projects/:slug/sources/:sourceId", page: SourcePage, access: "user", layout: "project", title: "Source", parent: "/projects/:slug/search" },
  { path: "/projects/:slug/sessions", page: SessionsPage, access: "user", layout: "project", title: "Sessions" },
  { path: "/projects/:slug/sessions/:id", page: SessionPage, access: "user", layout: "project", title: "Session", parent: "/projects/:slug/sessions" },
  { path: "/projects/:slug/activity", page: ActivityPage, access: "user", layout: "project", title: "Activity" },
  { path: "/projects/:slug/settings", page: SettingsPage, access: "user", layout: "project", title: "Settings" },
  { path: "/projects/:slug/keys", redirect: ({ slug }) => project(slug!, "settings") },
  { path: "/projects/:slug/admin", page: ProjectAdminPage, access: "user", layout: "project", title: "Admin" },
  { path: "/projects/:slug/members", redirect: ({ slug }) => project(slug!, "admin") },
  { path: "/projects/:slug/invitations", redirect: ({ slug }) => project(slug!, "admin") },
  { path: "/admin", redirect: () => "/admin/users" },
  { path: "/admin/users", page: AdminUsersPage, access: "superadmin", layout: "admin", title: "Users" },
  { path: "/admin/projects", page: AdminProjectsPage, access: "superadmin", layout: "admin", title: "Projects" },
  { path: "/admin/audit", page: AdminAuditPage, access: "superadmin", layout: "admin", title: "Audit log" },
];

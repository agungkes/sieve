import type { ComponentType } from "react";
import AdminAuditPage from "@/pages/admin/audit";
import AdminProjectsPage from "@/pages/admin/projects";
import AdminUsersPage from "@/pages/admin/users";
import DevicePage from "@/pages/device";
import HomePage from "@/pages/home";
import InvitePage from "@/pages/invite";
import OAuthConsentPage from "@/pages/oauth/consent";
import OAuthProjectPage from "@/pages/oauth/project";
import ProfilePage from "@/pages/profile";
import ActivityPage from "@/pages/project/activity";
import ProjectAdminPage from "@/pages/project/admin";
import AnalyticsPage from "@/pages/project/analytics";
import MemoriesPage from "@/pages/project/memories";
import OverviewPage from "@/pages/project/overview";
import SavingsPage from "@/pages/project/savings";
import SearchPage from "@/pages/project/search";
import SessionsPage from "@/pages/project/sessions";
import SessionPage from "@/pages/project/sessions/session";
import SettingsPage from "@/pages/project/settings";
import SourcePage from "@/pages/project/sources/source";
import ProjectsPage from "@/pages/projects";
import SignInPage from "@/pages/sign-in";
import SignUpPage from "@/pages/sign-up";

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

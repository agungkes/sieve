import type { ComponentType } from "react";
import AdminAuditPage from "@/pages/admin/audit";
import AdminProjectsPage from "@/pages/admin/projects";
import AdminUsersPage from "@/pages/admin/users";
import HomePage from "@/pages/home";
import InvitePage from "@/pages/invite";
import InvitationsPage from "@/pages/project/invitations";
import KeysPage from "@/pages/project/keys";
import MembersPage from "@/pages/project/members";
import MemoriesPage from "@/pages/project/memories";
import SourcesPage from "@/pages/project/sources";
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

// Every path here also needs the HTML shell from src/worker/routes/pages.tsx so deep links and reloads work.
export const routes: Route[] = [
  { path: "/", page: HomePage, access: "user" },
  { path: "/sign-in", page: SignInPage, access: "guest" },
  { path: "/sign-up", page: SignUpPage, access: "guest" },
  { path: "/invite/:id", page: InvitePage, access: "any" },
  { path: "/projects", page: ProjectsPage, access: "user", layout: "shell", title: "Projects" },
  { path: "/projects/:slug", redirect: ({ slug }) => `/projects/${encodeURIComponent(slug!)}/memories` },
  { path: "/projects/:slug/memories", page: MemoriesPage, access: "user", layout: "project", title: "Memories" },
  { path: "/projects/:slug/sources", page: SourcesPage, access: "user", layout: "project", title: "Shared sources" },
  { path: "/projects/:slug/sources/:sourceId", page: SourcePage, access: "user", layout: "project", title: "Source", parent: "/projects/:slug/sources" },
  { path: "/projects/:slug/members", page: MembersPage, access: "user", layout: "project", title: "Members" },
  { path: "/projects/:slug/invitations", page: InvitationsPage, access: "user", layout: "project", title: "Invitations" },
  { path: "/projects/:slug/keys", page: KeysPage, access: "user", layout: "project", title: "API keys" },
  { path: "/admin", redirect: () => "/admin/users" },
  { path: "/admin/users", page: AdminUsersPage, access: "superadmin", layout: "admin", title: "Users" },
  { path: "/admin/projects", page: AdminProjectsPage, access: "superadmin", layout: "admin", title: "Projects" },
  { path: "/admin/audit", page: AdminAuditPage, access: "superadmin", layout: "admin", title: "Audit log" },
];

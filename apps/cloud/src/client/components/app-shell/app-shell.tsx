import { createContext, Fragment, type ReactNode, useContext, useRef } from "react";
import { AppSidebar } from "@/components/app-shell/app-sidebar";
import { Link } from "@/components/link";
import { Page } from "@/components/page";
import { Failure, Loading } from "@/components/status";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type Console, useApi } from "@/lib/api";
import { match, usePath } from "@/lib/router";
import { PROJECT_KEY, useSession, WORKSPACE_KEY } from "@/lib/session";

export type Crumb = { label: string; href: string };

type Shell = Console & { reloading: boolean; refreshProjects: () => void };
const ShellContext = createContext<Shell | null>(null);

/** The signed-in user with their projects and workspaces, for pages inside the AppShell. */
export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell outside AppShell");
  return shell;
}

/**
 * Sidebar, header with breadcrumb, and the page column for every signed-in console page.
 * `trail` is the route's breadcrumb from the route table; the shell adds the project or platform admin crumb in front.
 */
export function AppShell({ layout, slug, trail, children }: { layout: "shell" | "project" | "admin"; slug?: string; trail: Crumb[]; children: ReactNode }) {
  const { signedOut } = useSession();
  const path = usePath();
  // Refetched on every navigation so the sidebar never misses a project or workspace that was just created, left or deleted;
  // the previous list stays on screen while it reloads.
  const [state, retry] = useApi<Console>("/api/projects", signedOut, path);
  const last = useRef<Console | null>(null);
  if (state.status === "ok") last.current = state.data;
  const data = last.current;
  if (!data) {
    return <Page>{state.status === "error" ? <Failure error={state.error} onRetry={retry} /> : <Loading what="your projects" />}</Page>;
  }

  const { user, projects, workspaces } = data;
  // Outside a project (profile, platform admin) the sidebar keeps showing the project used last in this tab,
  // except on the page of another workspace.
  const opened = match("/workspaces/:id", path)?.id;
  const recent = projects.find((p) => p.slug === (slug ?? sessionStorage.getItem(PROJECT_KEY)));
  const current = opened && recent?.workspace_id !== opened ? undefined : recent;
  // A project guest is not in its workspace, so there is none to show.
  const workspace = current
    ? workspaces.find((w) => w.id === current.workspace_id)
    : (workspaces.find((w) => w.id === (opened ?? sessionStorage.getItem(WORKSPACE_KEY))) ?? workspaces[0]);
  const root: Crumb[] =
    layout === "project" && slug
      ? [{ label: projects.find((p) => p.slug === slug)?.name ?? slug, href: `/projects/${encodeURIComponent(slug)}/overview` }]
      : layout === "admin"
        ? [{ label: "Platform admin", href: "/admin/users" }]
        : [];
  const crumbs = [...root, ...trail];

  return (
    <ShellContext.Provider value={{ user, projects, workspaces, reloading: state.status === "loading", refreshProjects: retry }}>
      <TooltipProvider>
        <SidebarProvider defaultOpen={!document.cookie.includes("sidebar_state=false")}>
          <a
            href="#content"
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-3 focus:font-semibold"
          >
            Skip to content
          </a>
          <AppSidebar user={user} projects={projects} workspaces={workspaces} workspace={workspace} current={current} />
          <SidebarInset>
            <header className="flex min-h-14 shrink-0 items-center gap-2 border-b px-2 py-1.5 sm:px-4">
              <SidebarTrigger />
              <Separator orientation="vertical" className="mr-1 data-vertical:h-5 data-vertical:self-center" />
              <Breadcrumb className="min-w-0">
                <BreadcrumbList>
                  {crumbs.map((crumb, i) => (
                    // The project crumb and the Overview crumb share an href, so crumbs are keyed by position.
                    <Fragment key={i}>
                      {i > 0 && <BreadcrumbSeparator />}
                      <BreadcrumbItem className="min-w-0">
                      {i === crumbs.length - 1 ? (
                        <BreadcrumbPage className="wrap-anywhere">{crumb.label}</BreadcrumbPage>
                      ) : (
                        <BreadcrumbLink asChild>
                          <Link href={crumb.href} className="wrap-anywhere">
                            {crumb.label}
                          </Link>
                        </BreadcrumbLink>
                      )}
                      </BreadcrumbItem>
                    </Fragment>
                  ))}
                </BreadcrumbList>
              </Breadcrumb>
            </header>
            <div id="content" tabIndex={-1} className="mx-auto w-full max-w-page px-4 pt-6 pb-16">
              {children}
            </div>
          </SidebarInset>
        </SidebarProvider>
      </TooltipProvider>
    </ShellContext.Provider>
  );
}

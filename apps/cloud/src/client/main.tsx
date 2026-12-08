import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { AdminLayout } from "@/components/admin-layout";
import { AppShell, type Crumb } from "@/components/app-shell/app-shell";
import { Page } from "@/components/page";
import { PageLoader } from "@/components/page-loader";
import { ProjectLayout } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { match, navigate, usePath } from "@/lib/router";
import { signedOAuthQuery } from "@/lib/oauth";
import { isSuperadmin, SessionProvider, useSession } from "@/lib/session";
import NotFoundPage from "@/pages/not-found";
import { type Route, routes } from "@/routes";

type PageRoute = Extract<Route, { page: unknown }>;

const fill = (pattern: string, params: Record<string, string>) => pattern.replace(/:(\w+)/g, (_, key: string) => encodeURIComponent(params[key] ?? ""));

/** The route's breadcrumb from the route table: its parents, then itself. */
function trail(route: PageRoute, params: Record<string, string>): Crumb[] {
  const crumbs: Crumb[] = [];
  let r: PageRoute | undefined = route;
  while (r) {
    crumbs.unshift({ label: r.title ?? "", href: fill(r.path, params) });
    const parent = r.parent;
    r = routes.find((x): x is PageRoute => "page" in x && x.path === parent);
  }
  return crumbs;
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return (
    <Page narrow>
      <Loading what="the page" />
    </Page>
  );
}

/** Picks the page for the current URL from the route table and applies its access rule and layout. */
function Router() {
  const path = usePath();
  const { state, reload } = useSession();
  if (state.status === "loading") return <Page narrow><Loading what="sieve cloud" /></Page>;
  if (state.status === "error") return <Page narrow><Failure error={state.error} onRetry={reload} /></Page>;
  const user = state.data?.user;

  for (const route of routes) {
    const params = match(route.path, path);
    if (!params) continue;
    if ("redirect" in route) return <Redirect to={route.redirect(params)} />;
    // An MCP client's authorization can ask a signed-in user to sign in again (prompt=login, max_age).
    if (route.access === "guest" && user && !signedOAuthQuery()) return <Redirect to="/" />;
    if ((route.access === "user" || route.access === "superadmin") && !user) {
      return <Redirect to={`/sign-in?next=${encodeURIComponent(path + location.search + location.hash)}`} />;
    }
    if (route.access === "superadmin" && !isSuperadmin(user!)) return <NotFoundPage />;
    const RoutePage = route.page;
    // Inside the layout, so the shell stays on screen while a page's chunk loads; keyed so an error resets per page.
    const page = (
      <PageLoader key={route.path} standalone={!route.layout}>
        <RoutePage {...params} />
      </PageLoader>
    );
    if (!route.layout) return page;
    return (
      <AppShell layout={route.layout} slug={params.slug} trail={trail(route, params)}>
        {route.layout === "project" ? (
          <ProjectLayout key={params.slug} slug={params.slug!}>
            {page}
          </ProjectLayout>
        ) : route.layout === "admin" ? (
          <AdminLayout title={route.title ?? ""}>{page}</AdminLayout>
        ) : (
          page
        )}
      </AppShell>
    );
  }
  return <NotFoundPage />;
}

createRoot(document.getElementById("root")!).render(
  <SessionProvider>
    <Router />
  </SessionProvider>,
);

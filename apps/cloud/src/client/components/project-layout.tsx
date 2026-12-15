import { createContext, type ReactNode, useContext } from "react";
import { useShell } from "@/components/app-shell/app-shell";
import { Link } from "@/components/link";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { type Load, type Project, type Stats, type User, useApi } from "@/lib/api";
import { plural } from "@/lib/format";
import { usePath } from "@/lib/router";
import { PROJECT_KEY, useSession } from "@/lib/session";

type ProjectScope = { project: Project; me: User; base: string; stats: Load<Stats>; refreshProjects: () => void };
const ProjectContext = createContext<ProjectScope | null>(null);

/** Project, signed-in user and API base for the page inside a ProjectLayout. */
export function useProject(): ProjectScope {
  const scope = useContext(ProjectContext);
  if (!scope) throw new Error("useProject outside ProjectLayout");
  return scope;
}

/** Heading, counts line and project scope for every /projects/:slug/* page, inside the app shell. */
export function ProjectLayout({ slug, children }: { slug: string; children: ReactNode }) {
  const { user, projects, reloading, refreshProjects } = useShell();
  const { signedOut } = useSession();
  const path = usePath();
  const base = `/api/projects/${encodeURIComponent(slug)}`;
  // Recounted on every route change so the line never shows numbers from before the last action.
  const [stats, retryStats] = useApi<Stats>(`${base}/stats`, signedOut, path);

  const project = projects.find((p) => p.slug === slug);
  if (!project) {
    // A project created or joined a moment ago is missing until the shell's list reloads.
    if (reloading) return <Loading what="the project" />;
    return (
      <>
        <h1>Project not found</h1>
        <Alert>There is no project "{slug}", or you are not a member of it.</Alert>
        <Link className={buttonVariants({ variant: "link", size: "inline" })} href="/projects">
          Go to your projects
        </Link>
      </>
    );
  }
  sessionStorage.setItem(PROJECT_KEY, project.slug);
  return (
    <ProjectContext.Provider value={{ project, me: user, base, stats, refreshProjects }}>
      <h1>{project.name}</h1>
      {stats.status === "loading" && <Loading what="project counts" />}
      {stats.status === "error" && <Failure error={stats.error} onRetry={retryStats} />}
      {stats.status === "ok" && (
        <p className="text-muted-foreground">
          <code>{project.slug}</code> · in {project.workspace_name} · you are {project.role} · {plural(stats.data.memories, "memory", "memories")} ·{" "}
          {plural(stats.data.sources, "shared source")} · {plural(stats.data.events, "sync event")}
        </p>
      )}
      {children}
    </ProjectContext.Provider>
  );
}

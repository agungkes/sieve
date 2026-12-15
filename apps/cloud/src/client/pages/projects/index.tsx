import { useShell } from "@/components/app-shell/app-shell";
import { Link } from "@/components/link";
import { ProjectList } from "@/components/project-list";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { navigate } from "@/lib/router";
import { PROJECT_KEY } from "@/lib/session";
import { CreateProject } from "./create-project";
import { CreateWorkspace } from "./create-workspace";

/** /projects: your workspaces with their projects, projects you were invited to alone, and forms to create either. */
export default function ProjectsPage() {
  const { projects, workspaces } = useShell();
  const guestOf = projects.filter((p) => !workspaces.some((w) => w.id === p.workspace_id));
  return (
    <>
      <h1>Your projects</h1>
      {!projects.length && !workspaces.length && (
        <Alert>You are not in any project yet. Create one, or open an invite link a teammate sent you.</Alert>
      )}
      {workspaces.map((w) => {
        const own = projects.filter((p) => p.workspace_id === w.id);
        return (
          <section key={w.id} aria-labelledby={`workspace-${w.id}`}>
            <h2 id={`workspace-${w.id}`} className="wrap-anywhere">
              {w.name}
            </h2>
            <p className="mb-3 text-muted-foreground">
              Workspace, you are {w.role}.{" "}
              <Link className={buttonVariants({ variant: "link", size: "inline" })} href={`/workspaces/${encodeURIComponent(w.id)}`}>
                Members and settings<span className="sr-only"> of {w.name}</span>
              </Link>
            </p>
            {own.length ? <ProjectList projects={own} /> : <Alert>No projects in this workspace yet.</Alert>}
          </section>
        );
      })}
      {guestOf.length > 0 && (
        <section aria-labelledby="guest-title">
          <h2 id="guest-title">Shared with you</h2>
          <p className="mb-3 text-muted-foreground">You were invited to these projects alone, not to the workspaces they are in.</p>
          <ProjectList projects={guestOf} />
        </section>
      )}
      <CreateProject
        autoFocus={projects.length > 0}
        onCreated={(slug) => {
          sessionStorage.setItem(PROJECT_KEY, slug);
          navigate(`/projects/${encodeURIComponent(slug)}/overview`);
        }}
      />
      <CreateWorkspace />
    </>
  );
}

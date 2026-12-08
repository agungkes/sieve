import { useShell } from "@/components/app-shell/app-shell";
import { ItemList } from "@/components/item-list";
import { Link } from "@/components/link";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { navigate } from "@/lib/router";
import { PROJECT_KEY } from "@/lib/session";
import { CreateProject } from "./create-project";

/** /projects: the projects you belong to, and a form to create one. */
export default function ProjectsPage() {
  const { projects } = useShell();
  return (
    <>
      <h1>Your projects</h1>
      {projects.length ? (
        <ItemList>
          {projects.map((p) => (
            <li key={p.id}>
              <Link className={buttonVariants({ variant: "link", size: "inline" })} href={`/projects/${encodeURIComponent(p.slug)}/memories`}>
                {p.name}
              </Link>
              <p className="text-muted-foreground">
                <code>{p.slug}</code> · you are {p.role}
              </p>
            </li>
          ))}
        </ItemList>
      ) : (
        <Alert>You are not in any project yet. Create one, or open an invite link a teammate sent you.</Alert>
      )}
      <CreateProject
        autoFocus={projects.length > 0}
        onCreated={(slug) => {
          sessionStorage.setItem(PROJECT_KEY, slug);
          navigate(`/projects/${encodeURIComponent(slug)}/memories`);
        }}
      />
    </>
  );
}

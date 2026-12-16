import { type FormEvent, useState } from "react";
import { useShell } from "@/components/app-shell/app-shell";
import { Invitations } from "@/components/invitations";
import { ItemList } from "@/components/item-list";
import { Link } from "@/components/link";
import { MemberRow } from "@/components/member-row";
import { ProjectList } from "@/components/project-list";
import { Failure, Loading } from "@/components/status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { auth, useApi, type Workspace, type WorkspaceMember } from "@/lib/api";
import { isAdmin, plural } from "@/lib/format";
import { navigate } from "@/lib/router";
import { PROJECT_KEY, useSession, WORKSPACE_KEY } from "@/lib/session";

/** /workspaces/:id: its projects, the people in it, and invite links that open all of it. */
export default function WorkspacePage({ id }: { id: string }) {
  const { workspaces, projects, reloading } = useShell();
  const workspace = workspaces.find((w) => w.id === id);
  if (!workspace) {
    if (reloading) return <Loading what="the workspace" />;
    return (
      <>
        <h1>Workspace not found</h1>
        <Alert>This workspace does not exist, or you are not a member of it.</Alert>
        <Link className={buttonVariants({ variant: "link", size: "inline" })} href="/projects">
          Go to your projects
        </Link>
      </>
    );
  }
  const own = projects.filter((p) => p.workspace_id === id);
  sessionStorage.setItem(WORKSPACE_KEY, id);
  // A project from another workspace would switch the sidebar back on the next page.
  if (!own.some((p) => p.slug === sessionStorage.getItem(PROJECT_KEY))) sessionStorage.removeItem(PROJECT_KEY);
  return (
    <>
      <h1 className="wrap-anywhere">{workspace.name}</h1>
      <p className="text-muted-foreground wrap-anywhere">
        Workspace <code>{workspace.slug}</code> · you are {workspace.role} · {plural(own.length, "project")}
      </p>
      <section aria-labelledby="projects-title">
        <h2 id="projects-title">Projects</h2>
        {own.length ? (
          <ProjectList projects={own} />
        ) : (
          <Alert>
            <AlertDescription>
              No projects here yet. Create one under <Link href="/projects">Projects</Link>, or run sieve link in a repo and pick this workspace.
            </AlertDescription>
          </Alert>
        )}
      </section>
      <Members key={id} workspace={workspace} />
      {isAdmin(workspace.role) && (
        <>
          <Invitations
            api={`/api/workspaces/${encodeURIComponent(id)}`}
            kind="workspace"
            place={workspace.name}
            onRemove={(i) => auth("/organization/remove-member", { memberIdOrEmail: i.joined_email, organizationId: id })}
          />
          <Rename key={workspace.name} workspace={workspace} />
        </>
      )}
    </>
  );
}

function Members({ workspace }: { workspace: Workspace }) {
  const { user, refreshProjects } = useShell();
  const { signedOut } = useSession();
  const [version, setVersion] = useState(0);
  const organizationId = workspace.id;
  const [state, retry] = useApi<{ members: WorkspaceMember[] }>(
    `/api/auth/organization/list-members?organizationId=${encodeURIComponent(organizationId)}`,
    signedOut,
    version,
  );
  const changed = () => setVersion((v) => v + 1);
  return (
    <section aria-labelledby="members-title">
      <h2 id="members-title">Members</h2>
      <p className="mb-3 text-muted-foreground">
        Members can open every project in this workspace, including ones added later, and create new ones. Admins also invite and remove people and
        can move projects out. To share a single project, invite the person from that project's Admin page.
      </p>
      {state.status === "loading" && <Loading what="members" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" && (
        <ItemList>
          {state.data.members.map((m) => (
            <MemberRow
              key={`${m.id}-${m.role}`}
              id={m.id}
              name={m.user.name}
              email={m.user.email}
              role={m.role}
              detail={m.role}
              mine={m.userId === user.id}
              myRole={workspace.role}
              kind="workspace"
              place={workspace.name}
              onRole={async (role) => {
                await auth("/organization/update-member-role", { memberId: m.id, role, organizationId });
                changed();
              }}
              onRemove={async () => {
                await auth("/organization/remove-member", { memberIdOrEmail: m.id, organizationId });
                changed();
              }}
              onLeave={async () => {
                await auth("/organization/leave", { organizationId });
                sessionStorage.removeItem(PROJECT_KEY);
                sessionStorage.removeItem(WORKSPACE_KEY);
                refreshProjects();
                navigate("/projects");
              }}
            />
          ))}
        </ItemList>
      )}
    </section>
  );
}

function Rename({ workspace }: { workspace: Workspace }) {
  const { refreshProjects } = useShell();
  const [name, setName] = useState(workspace.name);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) return setError("Enter a workspace name.");
    try {
      await auth("/organization/update", { data: { name: name.trim() }, organizationId: workspace.id });
      refreshProjects();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <section aria-labelledby="rename-title">
      <h2 id="rename-title">Rename workspace</h2>
      <form onSubmit={submit} noValidate>
        <Field>
          <FieldLabel htmlFor="workspace-rename">Workspace name</FieldLabel>
          <Input
            id="workspace-rename"
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-errormessage={error ? "rename-error" : undefined}
          />
          <FieldError id="rename-error">{error}</FieldError>
        </Field>
        <Button type="submit" variant="outline" className="mt-4" disabled={name.trim() === workspace.name}>
          Save name
        </Button>
      </form>
    </section>
  );
}

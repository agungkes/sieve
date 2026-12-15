import { useState } from "react";
import { ItemList } from "@/components/item-list";
import { MemberRow } from "@/components/member-row";
import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { type ProjectMember, request, useApi } from "@/lib/api";
import { navigate } from "@/lib/router";
import { useSession } from "@/lib/session";

const detail = (m: ProjectMember, workspace: string) =>
  m.project_role === null
    ? `${m.role}, through the workspace ${workspace}`
    : m.workspace_role
      ? `${m.role}, also in the workspace ${workspace}`
      : `${m.role}, this project only`;

export default function MembersPage() {
  const { project, me, base, refreshProjects } = useProject();
  const { signedOut: onSignedOut } = useSession();
  const [version, setVersion] = useState(0);
  const [state, retry] = useApi<{ members: ProjectMember[] }>(`${base}/members`, onSignedOut, version);
  const change = async (userId: string, init: { method: string; body?: unknown }) => {
    await request(`${base}/members/${encodeURIComponent(userId)}`, init);
    setVersion((v) => v + 1);
  };
  return (
    <section aria-labelledby="members-title">
      <h2 id="members-title">Members</h2>
      <p className="mb-3 text-muted-foreground">
        Everyone in the workspace {project.workspace_name} can open this project; their place is managed in the workspace. People invited to this
        project alone see nothing else there. Owners and admins invite people and revoke any key, members read and write project data.
      </p>
      {state.status === "loading" && <Loading what="members" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" && (
        <ItemList>
          {state.data.members.map((m) => {
            const direct = m.project_role !== null;
            // Removing someone who is also in the workspace would change nothing they can open.
            const removable = direct && m.workspace_role === null;
            return (
              <MemberRow
                key={`${m.user_id}-${m.project_role}`}
                id={m.user_id}
                name={m.name}
                email={m.email}
                role={m.project_role ?? m.role}
                detail={detail(m, project.workspace_name)}
                mine={m.user_id === me.id}
                myRole={project.role}
                kind="project"
                place={project.name}
                onRole={direct ? (role) => change(m.user_id, { method: "PATCH", body: { role } }) : undefined}
                onRemove={removable ? () => change(m.user_id, { method: "DELETE" }) : undefined}
                onLeave={
                  removable
                    ? async () => {
                        await request(`${base}/members/${encodeURIComponent(me.id)}`, { method: "DELETE" });
                        refreshProjects();
                        navigate("/projects");
                      }
                    : undefined
                }
              />
            );
          })}
        </ItemList>
      )}
    </section>
  );
}

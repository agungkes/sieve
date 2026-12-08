import { useState } from "react";
import { ItemList } from "@/components/item-list";
import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { type Member, useApi } from "@/lib/api";
import { navigate } from "@/lib/router";
import { useSession } from "@/lib/session";
import { MemberRow } from "./member-row";

export default function MembersPage() {
  const { project, me, refreshProjects } = useProject();
  const { signedOut: onSignedOut } = useSession();
  const onLeft = () => {
    refreshProjects();
    navigate("/projects");
  };
  const [version, setVersion] = useState(0);
  const [state, retry] = useApi<{ members: Member[] } | Member[]>(`/api/auth/organization/list-members?organizationId=${project.id}`, onSignedOut, version);
  const members = state.status === "ok" ? (Array.isArray(state.data) ? state.data : state.data.members) : [];
  return (
    <section aria-labelledby="members-title">
      <h2 id="members-title">Members</h2>
      <p className="mb-3 text-muted-foreground">
        Owners can do everything, including handing ownership to someone else. Admins invite and remove members and revoke any key. Members read and
        write project data and manage their own keys.
      </p>
      {state.status === "loading" && <Loading what="members" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" && (
        <ItemList>
          {members.map((m) => (
            <MemberRow key={`${m.id}-${m.role}`} m={m} project={project} me={me} onChanged={() => setVersion((v) => v + 1)} onLeft={onLeft} />
          ))}
        </ItemList>
      )}
    </section>
  );
}

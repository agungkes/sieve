import { useEffect } from "react";
import { Invitations } from "@/components/invitations";
import { useProject } from "@/components/project-layout";
import { request } from "@/lib/api";
import { isAdmin } from "@/lib/format";
import { navigate } from "@/lib/router";
import MembersPage from "@/pages/project/members";

/** Owners and admins: members and invite links on one page. Anyone else is sent to the project overview. */
export default function AdminPage() {
  const { project, base } = useProject();
  const allowed = isAdmin(project.role);
  useEffect(() => {
    if (!allowed) navigate(`/projects/${encodeURIComponent(project.slug)}/overview`, { replace: true });
  }, [allowed, project.slug]);
  if (!allowed) return null;
  return (
    <>
      <MembersPage />
      <Invitations
        api={base}
        kind="project"
        place={project.name}
        onRemove={(i) => request(`${base}/members/${encodeURIComponent(i.joined_id)}`, { method: "DELETE" })}
      />
    </>
  );
}

import { useEffect } from "react";
import { useProject } from "@/components/project-layout";
import { isAdmin } from "@/lib/format";
import { navigate } from "@/lib/router";
import InvitationsPage from "@/pages/project/invitations";
import MembersPage from "@/pages/project/members";

/** Owners and admins: members and invite links on one page. Anyone else is sent to the project overview. */
export default function AdminPage() {
  const { project } = useProject();
  const allowed = isAdmin(project.role);
  useEffect(() => {
    if (!allowed) navigate(`/projects/${encodeURIComponent(project.slug)}/overview`, { replace: true });
  }, [allowed, project.slug]);
  if (!allowed) return null;
  return (
    <>
      <MembersPage />
      <InvitationsPage />
    </>
  );
}

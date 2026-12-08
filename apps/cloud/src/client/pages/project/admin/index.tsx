import { useProject } from "@/components/project-layout";
import { Alert } from "@/components/ui/alert";
import { isAdmin } from "@/lib/format";
import InvitationsPage from "@/pages/project/invitations";
import MembersPage from "@/pages/project/members";

/** Owners and admins: members and invite links on one page. */
export default function AdminPage() {
  const { project } = useProject();
  if (!isAdmin(project.role)) {
    return (
      <>
        <h2>Admin</h2>
        <Alert>Only owners and admins of this project can manage members and invitations. You are {project.role}.</Alert>
      </>
    );
  }
  return (
    <>
      <MembersPage />
      <InvitationsPage />
    </>
  );
}

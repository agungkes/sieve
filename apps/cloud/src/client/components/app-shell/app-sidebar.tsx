import { FileTextIcon, FolderKanbanIcon, KeyRoundIcon, NotebookTextIcon, ScrollTextIcon, UserCogIcon, UserPlusIcon, UsersIcon } from "lucide-react";
import { NavGroup, type NavItem } from "@/components/app-shell/nav-group";
import { NavUser } from "@/components/app-shell/nav-user";
import { ProjectSwitcher } from "@/components/app-shell/project-switcher";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarRail } from "@/components/ui/sidebar";
import type { Project, User } from "@/lib/api";
import { isAdmin } from "@/lib/format";
import { usePath } from "@/lib/router";

// Icons stay visible when the sidebar collapses to its icon rail, so each one names its page's content.
export function AppSidebar({ user, projects, current }: { user: User; projects: Project[]; current?: Project }) {
  const path = usePath();
  const isAt = (href: string) => path === href || path.startsWith(`${href}/`);
  const item = (href: string, title: string, icon: NavItem["icon"]): NavItem => ({ href, title, icon, active: isAt(href) });
  const base = current && `/projects/${encodeURIComponent(current.slug)}`;
  const projectItems = base
    ? [
        item(`${base}/memories`, "Memories", NotebookTextIcon),
        item(`${base}/sources`, "Shared sources", FileTextIcon),
        item(`${base}/members`, "Members", UsersIcon),
        ...(isAdmin(current.role) ? [item(`${base}/invitations`, "Invitations", UserPlusIcon)] : []),
        item(`${base}/keys`, "API keys", KeyRoundIcon),
      ]
    : [];
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <ProjectSwitcher projects={projects} current={current} />
      </SidebarHeader>
      <SidebarContent>
        {projectItems.length > 0 && <NavGroup label="Project" items={projectItems} />}
        {user.superadmin && (
          <NavGroup
            label="Platform admin"
            items={[
              item("/admin/users", "Users", UserCogIcon),
              item("/admin/projects", "Projects", FolderKanbanIcon),
              item("/admin/audit", "Audit log", ScrollTextIcon),
            ]}
          />
        )}
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

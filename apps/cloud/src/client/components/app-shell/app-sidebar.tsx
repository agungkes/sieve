import {
  Building2Icon,
  ChartColumnIcon,
  CloudUploadIcon,
  FolderKanbanIcon,
  LayoutDashboardIcon,
  MessagesSquareIcon,
  NotebookTextIcon,
  ScrollTextIcon,
  SearchIcon,
  SettingsIcon,
  ShieldUserIcon,
  ShrinkIcon,
  UserCogIcon,
  UserRoundIcon,
} from "lucide-react";
import { NavGroup, type NavItem } from "@/components/app-shell/nav-group";
import { NavUser } from "@/components/app-shell/nav-user";
import { ThemeMenu } from "@/components/app-shell/theme-menu";
import { WorkspaceSwitcher } from "@/components/app-shell/workspace-switcher";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarRail } from "@/components/ui/sidebar";
import type { Project, User, Workspace } from "@/lib/api";
import { isAdmin } from "@/lib/format";
import { usePath } from "@/lib/router";

// Icons stay visible when the sidebar collapses to its icon rail, so each one names its page's content.
export function AppSidebar({
  user,
  projects,
  workspaces,
  workspace,
  current,
}: {
  user: User;
  projects: Project[];
  workspaces: Workspace[];
  workspace?: Workspace;
  current?: Project;
}) {
  const path = usePath();
  const isAt = (...hrefs: string[]) => hrefs.some((href) => path === href || path.startsWith(`${href}/`));
  const item = (href: string, title: string, icon: NavItem["icon"], also: string[] = []): NavItem => ({ href, title, icon, active: isAt(href, ...also) });
  const base = current && `/projects/${encodeURIComponent(current.slug)}`;
  const profile = item("/profile", "Profile", UserRoundIcon);
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <WorkspaceSwitcher projects={projects} workspaces={workspaces} workspace={workspace} project={current} />
      </SidebarHeader>
      <SidebarContent>
        {workspace && <NavGroup items={[item(`/workspaces/${encodeURIComponent(workspace.id)}`, "Projects and members", Building2Icon)]} />}
        {base && (
          <NavGroup
            label={current.name}
            items={[
              item(`${base}/overview`, "Overview", LayoutDashboardIcon),
              item(`${base}/analytics`, "Analytics", ChartColumnIcon),
              item(`${base}/savings`, "Savings", ShrinkIcon),
              item(`${base}/memories`, "Memory", NotebookTextIcon),
            ]}
          />
        )}
        <NavGroup
          label="More"
          items={
            base
              ? [
                  profile,
                  // A source page is reached from Search, so Search stays marked there.
                  item(`${base}/search`, "Search", SearchIcon, [`${base}/sources`]),
                  item(`${base}/sessions`, "Sessions", MessagesSquareIcon),
                  item(`${base}/activity`, "Activity", CloudUploadIcon),
                  item(`${base}/settings`, "Settings", SettingsIcon),
                ]
              : [profile]
          }
        />
        {base && current && isAdmin(current.role) && <NavGroup label="Owner" items={[item(`${base}/admin`, "Admin", ShieldUserIcon)]} />}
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
        <ThemeMenu />
        <NavUser user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

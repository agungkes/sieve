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
import { ProjectSwitcher } from "@/components/app-shell/project-switcher";
import { ThemeMenu } from "@/components/app-shell/theme-menu";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarRail } from "@/components/ui/sidebar";
import type { Project, User, Workspace } from "@/lib/api";
import { isAdmin } from "@/lib/format";
import { usePath } from "@/lib/router";

// Icons stay visible when the sidebar collapses to its icon rail, so each one names its page's content.
export function AppSidebar({ user, projects, workspaces, current }: { user: User; projects: Project[]; workspaces: Workspace[]; current?: Project }) {
  const path = usePath();
  const isAt = (...hrefs: string[]) => hrefs.some((href) => path === href || path.startsWith(`${href}/`));
  const item = (href: string, title: string, icon: NavItem["icon"], also: string[] = []): NavItem => ({ href, title, icon, active: isAt(href, ...also) });
  const base = current && `/projects/${encodeURIComponent(current.slug)}`;
  // A project guest is not in its workspace, so there is no workspace page to open.
  const workspace = workspaces.find((w) => w.id === current?.workspace_id);
  const profile = item("/profile", "Profile", UserRoundIcon);
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <ProjectSwitcher projects={projects} current={current} />
      </SidebarHeader>
      <SidebarContent>
        {base && (
          <NavGroup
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
                  ...(workspace ? [item(`/workspaces/${encodeURIComponent(workspace.id)}`, "Workspace", Building2Icon)] : []),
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

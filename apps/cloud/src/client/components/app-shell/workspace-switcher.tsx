import { ChevronsUpDownIcon, PlusIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import type { Project, Workspace } from "@/lib/api";
import { plural } from "@/lib/format";
import { navigate } from "@/lib/router";

/**
 * The user's workspaces; the current one is checked and picking one opens its page. Projects they were invited to
 * alone are listed below, because their workspace is not open to them.
 */
export function WorkspaceSwitcher({
  projects,
  workspaces,
  workspace,
  project,
}: {
  projects: Project[];
  workspaces: Workspace[];
  workspace?: Workspace;
  project?: Project;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const go = (to: string) => {
    setOpenMobile(false);
    navigate(to);
  };
  const shared = projects.filter((p) => !workspaces.some((w) => w.id === p.workspace_id));
  // Without a workspace, an open project is one shared with the user alone.
  const current = workspace ?? project;
  const detail = workspace
    ? plural(projects.filter((p) => p.workspace_id === workspace.id).length, "project")
    : project
      ? "Shared with you"
      : plural(shared.length, "shared project");
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground">
              {/* The first letter is the only mark: no logos are invented. */}
              <span
                aria-hidden="true"
                className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-base font-semibold text-sidebar-primary-foreground uppercase"
              >
                {current ? current.name.trim().charAt(0) : <PlusIcon />}
              </span>
              <span className="grid flex-1 text-left leading-tight">
                <span className="sr-only">Switch workspace. Current: </span>
                <span className="truncate font-semibold">{current?.name ?? "No workspace yet"}</span>
                <span className="truncate text-xs">{detail}</span>
              </span>
              <ChevronsUpDownIcon aria-hidden="true" className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56" align="start" side={isMobile ? "bottom" : "right"} sideOffset={4}>
            {(workspaces.length > 0 || shared.length > 0) && (
              <>
                <DropdownMenuRadioGroup value={current?.id ?? ""}>
                  {workspaces.length > 0 && <DropdownMenuLabel>Workspaces</DropdownMenuLabel>}
                  {workspaces.map((w) => (
                    <DropdownMenuRadioItem key={w.id} value={w.id} onSelect={() => go(`/workspaces/${encodeURIComponent(w.id)}`)} className="wrap-anywhere">
                      {w.name}
                    </DropdownMenuRadioItem>
                  ))}
                  {shared.length > 0 && <DropdownMenuLabel>Projects shared with you</DropdownMenuLabel>}
                  {shared.map((p) => (
                    <DropdownMenuRadioItem key={p.id} value={p.id} onSelect={() => go(`/projects/${encodeURIComponent(p.slug)}/overview`)} className="wrap-anywhere">
                      {p.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onSelect={() => go("/projects")}>
              <PlusIcon aria-hidden="true" />
              New project or workspace
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

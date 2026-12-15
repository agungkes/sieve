import { ChevronsUpDownIcon, PlusIcon } from "lucide-react";
import { Fragment } from "react";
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
import type { Project } from "@/lib/api";
import { navigate } from "@/lib/router";
import { PROJECT_KEY } from "@/lib/session";

/** The signed-in user's projects by workspace; the current one is checked. Picking one opens its overview. */
export function ProjectSwitcher({ projects, current }: { projects: Project[]; current?: Project }) {
  const { isMobile, setOpenMobile } = useSidebar();
  const go = (to: string) => {
    setOpenMobile(false);
    navigate(to);
  };
  const open = (slug: string) => {
    sessionStorage.setItem(PROJECT_KEY, slug);
    go(`/projects/${encodeURIComponent(slug)}/overview`);
  };
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground">
              {/* The project's first letter is its only mark: no logos are invented. */}
              <span
                aria-hidden="true"
                className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-base font-semibold text-sidebar-primary-foreground uppercase"
              >
                {current ? current.name.trim().charAt(0) : <PlusIcon />}
              </span>
              <span className="grid flex-1 text-left leading-tight">
                <span className="sr-only">Switch project. Current project: </span>
                <span className="truncate font-semibold">{current?.name ?? (projects.length ? "Choose a project" : "No projects yet")}</span>
                <span className="truncate text-xs">{current ? `in ${current.workspace_name}` : `${projects.length} ${projects.length === 1 ? "project" : "projects"}`}</span>
              </span>
              <ChevronsUpDownIcon aria-hidden="true" className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56" align="start" side={isMobile ? "bottom" : "right"} sideOffset={4}>
            {projects.length > 0 && (
              <>
                <DropdownMenuRadioGroup value={current?.slug ?? ""}>
                  {/* The server sorts by workspace, so a label goes wherever the workspace changes. */}
                  {projects.map((p, i) => (
                    <Fragment key={p.id}>
                      {p.workspace_id !== projects[i - 1]?.workspace_id && <DropdownMenuLabel className="wrap-anywhere">{p.workspace_name}</DropdownMenuLabel>}
                      <DropdownMenuRadioItem value={p.slug} onSelect={() => open(p.slug)} className="wrap-anywhere">
                        {p.name}
                      </DropdownMenuRadioItem>
                    </Fragment>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onSelect={() => go("/projects")}>
              <PlusIcon aria-hidden="true" />
              New project
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

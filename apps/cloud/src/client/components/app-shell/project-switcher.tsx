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
import type { Project } from "@/lib/api";
import { navigate } from "@/lib/router";
import { PROJECT_KEY } from "@/lib/session";

/** The signed-in user's projects; the current one is checked. Picking one opens its memories. */
export function ProjectSwitcher({ projects, current }: { projects: Project[]; current?: Project }) {
  const { isMobile, setOpenMobile } = useSidebar();
  const go = (to: string) => {
    setOpenMobile(false);
    navigate(to);
  };
  const open = (slug: string) => {
    sessionStorage.setItem(PROJECT_KEY, slug);
    go(`/projects/${encodeURIComponent(slug)}/memories`);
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
                <span className="truncate text-xs">{current ? `you are ${current.role}` : `${projects.length} ${projects.length === 1 ? "project" : "projects"}`}</span>
              </span>
              <ChevronsUpDownIcon aria-hidden="true" className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56" align="start" side={isMobile ? "bottom" : "right"} sideOffset={4}>
            {projects.length > 0 && (
              <>
                <DropdownMenuLabel>Your projects</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={current?.slug ?? ""}>
                  {projects.map((p) => (
                    <DropdownMenuRadioItem key={p.id} value={p.slug} onSelect={() => open(p.slug)} className="wrap-anywhere">
                      {p.name}
                    </DropdownMenuRadioItem>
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

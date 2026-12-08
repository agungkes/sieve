import type { LucideIcon } from "lucide-react";
import { Link } from "@/components/link";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";

export type NavItem = { href: string; title: string; icon: LucideIcon; active: boolean };

/** One group of page links, labelled unless it is the first. The open page is marked by background, weight and aria-current, never by color alone. */
export function NavGroup({ label, items }: { label?: string; items: NavItem[] }) {
  // The mobile sheet stays open after an in-app navigation unless it is closed here.
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarGroup>
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarMenu>
        {items.map(({ href, title, icon: Icon, active }) => (
          <SidebarMenuItem key={href}>
            <SidebarMenuButton asChild isActive={active} tooltip={title}>
              <Link href={href} aria-current={active ? "page" : undefined} onClick={() => setOpenMobile(false)}>
                <Icon aria-hidden="true" />
                <span>{title}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}

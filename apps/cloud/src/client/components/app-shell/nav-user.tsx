import { LogOutIcon } from "lucide-react";
import { Link } from "@/components/link";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import type { User } from "@/lib/api";
import { usePath } from "@/lib/router";
import { useSession } from "@/lib/session";

// Accounts have no photos, so the avatar is always the initials of the name.
const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join("")
    .toUpperCase() || "?";

/** Sidebar footer: who is signed in (a link to Profile), and Sign out. */
export function NavUser({ user }: { user: User }) {
  const { setOpenMobile } = useSidebar();
  const { signOut } = useSession();
  const active = usePath() === "/profile";
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton asChild size="lg" isActive={active} tooltip={`Profile: ${user.name}`}>
          <Link href="/profile" aria-current={active ? "page" : undefined} onClick={() => setOpenMobile(false)}>
            <Avatar aria-hidden="true" className="size-8 rounded-md">
              <AvatarFallback className="rounded-md">{initials(user.name)}</AvatarFallback>
            </Avatar>
            <span className="grid flex-1 text-left leading-tight">
              <span className="sr-only">Your profile: </span>
              <span className="truncate font-semibold">{user.name}</span>
              <span className="truncate text-xs">{user.email}</span>
            </span>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton tooltip="Sign out" onClick={() => signOut()}>
          <LogOutIcon aria-hidden="true" />
          <span>Sign out</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

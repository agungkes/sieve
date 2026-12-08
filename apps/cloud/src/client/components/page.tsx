import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The console's main column; `narrow` for sign-in, invite and status screens. */
export function Page({ narrow, children }: { narrow?: boolean; children: ReactNode }) {
  return <main className={cn("mx-auto max-w-page px-4 pt-6 pb-16", narrow && "max-w-narrow pt-16")}>{children}</main>;
}

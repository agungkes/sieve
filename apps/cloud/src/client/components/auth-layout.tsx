import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

/** Shell for the signed-out screens (shadcn login-03): product name above one centered card on the muted background. */
export function AuthLayout({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <p className="flex items-center gap-2 self-center font-medium">
          {/* Same mark as the workspace switcher, a first letter: no logo is invented. */}
          <span aria-hidden="true" className="flex size-6 items-center justify-center rounded-md bg-primary text-sm font-semibold text-primary-foreground">
            s
          </span>
          sieve cloud
        </p>
        <Card>
          <CardHeader className="text-center">
            <h1 className="mb-0 font-heading text-xl font-medium">{title}</h1>
            {description && <CardDescription>{description}</CardDescription>}
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </div>
    </main>
  );
}

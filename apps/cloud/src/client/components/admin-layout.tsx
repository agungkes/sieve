import type { ReactNode } from "react";

/** Heading for the /admin/* pages (super admins only; the Worker answers 404 to everyone else). The sections are in the sidebar. */
export function AdminLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h1>Platform admin</h1>
      <p className="text-muted-foreground">
        Metadata only: who uses sieve and how much. Project content (memories, sources, key labels) is not shown here.
      </p>
      <section aria-labelledby="admin-section-title">
        <h2 id="admin-section-title">{title}</h2>
        {children}
      </section>
    </>
  );
}

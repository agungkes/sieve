import type { ReactNode } from "react";

/** A row of headline numbers; each Tile is a term and its value, so screen readers hear them as pairs. */
export function Tiles({ children }: { children: ReactNode }) {
  return <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">{children}</dl>;
}

export function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-md border bg-card p-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
      {note && <dd className="text-sm text-muted-foreground">{note}</dd>}
    </div>
  );
}

import { ItemList } from "@/components/item-list";
import { Link } from "@/components/link";
import { buttonVariants } from "@/components/ui/button";
import type { SessionSummary } from "@/lib/api";
import { plural, when } from "@/lib/format";

/** "2026-12-08 09:14 UTC to 10:02 UTC", or the full end when the session crossed midnight. */
export const span = (start: number, end: number) => {
  const [a, b] = [when(start), when(end)];
  return `${a} to ${a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b}`;
};

export function SessionList({ slug, sessions }: { slug: string; sessions: SessionSummary[] }) {
  return (
    <ItemList>
      {sessions.map((s) => (
        <li key={s.id}>
          <Link
            className={buttonVariants({ variant: "link", size: "inline" })}
            href={`/projects/${encodeURIComponent(slug)}/sessions/${encodeURIComponent(s.id)}`}
          >
            <span className="wrap-anywhere">{s.title || "Session without a title"}</span>
          </Link>
          <p className="text-muted-foreground wrap-anywhere">
            {s.agent} · {span(s.started_at, s.ended_at)} · {plural(s.events, "event")}
          </p>
        </li>
      ))}
    </ItemList>
  );
}

import { ItemList } from "@/components/item-list";
import { Link } from "@/components/link";
import { buttonVariants } from "@/components/ui/button";
import type { ActivityEvent } from "@/lib/api";
import { by, when } from "@/lib/format";

/** Recent pushes: a memory links to Memory filtered by its key, a shared source to its page. */
export function ActivityList({ slug, events }: { slug: string; events: ActivityEvent[] }) {
  const project = `/projects/${encodeURIComponent(slug)}`;
  return (
    <ItemList>
      {events.map((e) => {
        const memory = e.entity_type === "memory";
        const name = e.label || e.source_id || "unnamed";
        const href = memory
          ? `${project}/memories?q=${encodeURIComponent(e.label ?? "")}`
          : e.source_id
            ? `${project}/sources/${encodeURIComponent(e.source_id)}`
            : null;
        return (
          <li key={e.seq}>
            <p>
              <span className="font-semibold">{memory ? "Memory saved: " : "Source shared: "}</span>
              {href ? (
                <Link className={buttonVariants({ variant: "link", size: "inline" })} href={href}>
                  <span className="wrap-anywhere">{name}</span>
                </Link>
              ) : (
                <span className="wrap-anywhere">{name}</span>
              )}
            </p>
            <p className="text-muted-foreground">
              {when(e.received_at)}
              {by(e.author)}
            </p>
          </li>
        );
      })}
    </ItemList>
  );
}

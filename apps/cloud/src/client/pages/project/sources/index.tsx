import { useEffect } from "react";
import { ItemList } from "@/components/item-list";
import { Link } from "@/components/link";
import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { type Source, useApi } from "@/lib/api";
import { by, day, plural, size } from "@/lib/format";
import { useSession } from "@/lib/session";

const sourceHref = (slug: string, sourceId: string) => `/projects/${encodeURIComponent(slug)}/sources/${encodeURIComponent(sourceId)}`;

/** The project's shared sources; Search shows this list while there is no query. */
export default function SourcesPage() {
  const { project, base } = useProject();
  const { signedOut } = useSession();
  const [state, retry] = useApi<{ sources: Source[] }>(`${base}/sources`, signedOut);
  // Back from a source the URL carries #<source id>: focus that row once the list loads, so keyboard users keep their place.
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (state.status === "ok" && id) document.querySelector<HTMLElement>(`[data-source="${CSS.escape(id)}"]`)?.focus();
  }, [state.status]);
  return (
    <section aria-labelledby="sources-title">
      <h3 id="sources-title">Shared sources</h3>
      {state.status === "loading" && <Loading what="shared sources" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" &&
        (state.data.sources.length ? (
          <ItemList>
            {state.data.sources.map((s) => (
              <li key={s.source_id}>
                <Link className={buttonVariants({ variant: "link", size: "inline" })} data-source={s.source_id} href={sourceHref(project.slug, s.source_id)}>
                  {s.label || s.source_id}
                </Link>
                <p className="text-muted-foreground">
                  <code>{s.source_id}</code> · {plural(s.chunk_count, "chunk")} · {size(s.bytes)} · shared {day(s.created_at)}
                  {by(s.author)}
                </p>
              </li>
            ))}
          </ItemList>
        ) : (
          <Alert>No shared sources yet. Index one with sieve_index through /mcp, or with share_to_cloud from a local sieve.</Alert>
        ))}
    </section>
  );
}

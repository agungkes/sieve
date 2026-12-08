import { useEffect, useRef } from "react";
import { OrderedItemList } from "@/components/item-list";
import { Link } from "@/components/link";
import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { type Chunk, type Source, useApi } from "@/lib/api";
import { by, plural, size } from "@/lib/format";
import { useSession } from "@/lib/session";

/** /projects/:slug/sources/:sourceId: one shared source and its chunks. */
export default function SourcePage({ sourceId }: { sourceId: string }) {
  const { project, base } = useProject();
  const { signedOut } = useSession();
  const [state, retry] = useApi<{ source: Source; chunks: Chunk[] }>(`${base}/sources/${encodeURIComponent(sourceId)}`, signedOut);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (state.status === "ok") heading.current?.focus();
  }, [state.status]);
  return (
    <section aria-labelledby="source-title" className="mt-6">
      <Link className={buttonVariants({ variant: "outline" })} href={`/projects/${encodeURIComponent(project.slug)}/sources#${encodeURIComponent(sourceId)}`}>
        Back to all sources
      </Link>
      {state.status === "loading" && <Loading what="the source" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" && (
        <>
          <h2 id="source-title" ref={heading} tabIndex={-1} className="wrap-anywhere">
            {state.data.source.label || state.data.source.source_id}
          </h2>
          <p className="text-muted-foreground">
            <code>{state.data.source.source_id}</code> · {plural(state.data.source.chunk_count, "chunk")} · {size(state.data.source.bytes)}
            {state.data.source.kind && <> · kind: {state.data.source.kind}</>}
            {by(state.data.source.author)}
          </p>
          {state.data.chunks.length ? (
            <OrderedItemList className="mt-3">
              {state.data.chunks.map((c) => (
                <li key={c.ord}>
                  <h3 className="mt-0">{c.heading || "Before the first heading"}</h3>
                  <pre className="self-stretch rounded-md border bg-card p-3 whitespace-pre-wrap wrap-anywhere">{c.content}</pre>
                </li>
              ))}
            </OrderedItemList>
          ) : (
            <Alert className="mt-3">This source was shared with no chunks, so there is nothing to show.</Alert>
          )}
        </>
      )}
    </section>
  );
}

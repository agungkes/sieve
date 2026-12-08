import { useState } from "react";
import { ItemList } from "@/components/item-list";
import { Link } from "@/components/link";
import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { type Memory, type SearchHit, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { MemoryList } from "@/pages/project/memories/memory-list";
import SourcesPage from "@/pages/project/sources";

function Results({ query }: { query: string }) {
  const { project, base } = useProject();
  const { signedOut } = useSession();
  const [state, retry] = useApi<{ memories: Memory[]; hits: SearchHit[] }>(`${base}/search?q=${encodeURIComponent(query)}`, signedOut);
  if (state.status === "loading") return <Loading what="results" />;
  if (state.status === "error") return <Failure error={state.error} onRetry={retry} />;
  // Memory matches come back in both lists; they are shown once, under Memories.
  const hits = state.data.hits.filter((h) => h.sourceId !== "memory");
  const { memories } = state.data;
  if (!memories.length && !hits.length) {
    return <Alert className="mt-3 wrap-anywhere">Nothing matches "{query}". Try fewer or different words.</Alert>;
  }
  return (
    <>
      <h3>Memories</h3>
      {memories.length ? <MemoryList memories={memories} /> : <p className="text-muted-foreground">No memories match.</p>}
      <h3>Shared sources</h3>
      {hits.length ? (
        <ItemList>
          {hits.map((h, i) => (
            <li key={`${h.sourceId}-${i}`}>
              <Link
                className={buttonVariants({ variant: "link", size: "inline" })}
                href={`/projects/${encodeURIComponent(project.slug)}/sources/${encodeURIComponent(h.sourceId)}`}
              >
                <span className="wrap-anywhere">{h.label || h.sourceId}</span>
              </Link>
              {h.heading && <p className="text-muted-foreground wrap-anywhere">{h.heading}</p>}
              <p className="whitespace-pre-wrap wrap-anywhere">{h.snippet}</p>
            </li>
          ))}
        </ItemList>
      ) : (
        <p className="text-muted-foreground">No shared sources match.</p>
      )}
    </>
  );
}

export default function SearchPage() {
  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get("q")?.trim() ?? "");
  const [draft, setDraft] = useState(query);
  const search = (q: string) => {
    setDraft(q);
    setQuery(q);
    // The query lives in the URL so reload and Back return to the same results.
    history.replaceState(null, "", q ? `?q=${encodeURIComponent(q)}` : location.pathname);
  };
  return (
    <section aria-labelledby="search-title">
      <h2 id="search-title">Search</h2>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          search(draft.trim().slice(0, 500));
        }}
      >
        <Field>
          <FieldLabel htmlFor="search-query">Search memories and shared sources</FieldLabel>
          <div className="flex flex-wrap gap-2">
            <Input
              id="search-query"
              type="search"
              maxLength={500}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="w-auto grow basis-56"
            />
            <Button type="submit" variant="outline">
              Search
            </Button>
            {query && (
              <Button variant="outline" onClick={() => search("")}>
                Clear search
              </Button>
            )}
          </div>
        </Field>
      </form>
      {query ? (
        <>
          <p className="mt-1 text-muted-foreground wrap-anywhere">Matches for "{query}"</p>
          <Results key={query} query={query} />
        </>
      ) : (
        <SourcesPage />
      )}
    </section>
  );
}

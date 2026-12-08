import { useState } from "react";
import { ItemList } from "@/components/item-list";
import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { type Memory, useApi } from "@/lib/api";
import { by, day } from "@/lib/format";
import { useSession } from "@/lib/session";

export default function MemoriesPage() {
  const { base } = useProject();
  const { signedOut: onSignedOut } = useSession();
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [state, retry] = useApi<{ memories: Memory[] }>(`${base}/memories${query ? `?q=${encodeURIComponent(query)}` : ""}`, onSignedOut);
  return (
    <section aria-labelledby="memories-title">
      <h2 id="memories-title">Memories</h2>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(draft.trim());
        }}
      >
        <Field>
          <FieldLabel htmlFor="memory-query">Search memories</FieldLabel>
          <div className="flex flex-wrap gap-2">
            <Input id="memory-query" type="search" value={draft} onChange={(e) => setDraft(e.target.value)} className="w-auto grow basis-56" />
            <Button type="submit" variant="outline">
              Search
            </Button>
            {query && (
              <Button
                variant="outline"
                onClick={() => {
                  setDraft("");
                  setQuery("");
                }}
              >
                Show recent
              </Button>
            )}
          </div>
        </Field>
      </form>
      <p className="mt-1 mb-2 text-muted-foreground wrap-anywhere">{query ? `Matches for "${query}"` : "Most recently updated first"}</p>
      {state.status === "loading" && <Loading what="memories" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" &&
        (state.data.memories.length ? (
          <ItemList>
            {state.data.memories.map((m) => (
              <li key={m.key}>
                <p className="font-semibold">
                  <code>{m.key}</code>
                </p>
                <p className="text-muted-foreground">
                  Updated {day(m.updated_at)}
                  {by(m.author)}
                  {m.tags.length > 0 && <> · tags: {m.tags.join(", ")}</>}
                </p>
                <p className="whitespace-pre-wrap wrap-anywhere">{m.content}</p>
              </li>
            ))}
          </ItemList>
        ) : (
          <Alert className="wrap-anywhere">
            {query
              ? `No memories match "${query}". Try fewer words, or show recent memories.`
              : "No memories yet. An agent saves one with sieve_remember, from a local sieve-mcp with cloud sync or through /mcp with an API key from the API keys tab."}
          </Alert>
        ))}
    </section>
  );
}

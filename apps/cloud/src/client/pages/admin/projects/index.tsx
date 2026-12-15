import { useState } from "react";
import { ItemList } from "@/components/item-list";
import { Reveal } from "@/components/reveal";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { useApi } from "@/lib/api";
import { day, plural } from "@/lib/format";
import { useSession } from "@/lib/session";
import { DeleteProject } from "./delete-project";

export type AdminProject = {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  workspace_name: string | null;
  owners: Array<{ name: string; email: string }>;
  members: number;
  memories: number;
  sources: number;
  chunks: number;
  keys: number;
  events: number;
  last_activity: number | null;
};

export default function AdminProjectsPage() {
  const { signedOut: onSignedOut } = useSession();
  const [version, setVersion] = useState(0);
  const [state, retry] = useApi<{ projects: AdminProject[] }>("/api/admin/projects", onSignedOut, version);
  if (state.status === "loading") return <Loading what="projects" />;
  if (state.status === "error") return <Failure error={state.error} onRetry={retry} />;
  if (!state.data.projects.length) return <Alert>No projects yet.</Alert>;
  return (
    <ItemList>
      {state.data.projects.map((p) => (
        <li key={p.id}>
          <p className="font-semibold wrap-anywhere">
            {p.name} <code>{p.slug}</code>
          </p>
          <p className="text-muted-foreground wrap-anywhere">
            {p.workspace_name && `In ${p.workspace_name} · `}
            {p.owners.length ? `Owned by ${p.owners.map((o) => o.email).join(", ")}` : "No owner (legacy project, not claimed)"} ·{" "}
            {plural(p.members, "member")} · created {day(p.created_at)}
          </p>
          <p className="text-muted-foreground">
            {plural(p.memories, "memory", "memories")} · {plural(p.sources, "shared source")} · {plural(p.chunks, "chunk")} ·{" "}
            {plural(p.keys, "active key")} · {plural(p.events, "sync event")} · {p.last_activity ? `last activity ${day(p.last_activity)}` : "no activity yet"}
          </p>
          <Reveal label="Delete project">{(close) => <DeleteProject project={p} close={close} onDone={() => setVersion((v) => v + 1)} />}</Reveal>
        </li>
      ))}
    </ItemList>
  );
}

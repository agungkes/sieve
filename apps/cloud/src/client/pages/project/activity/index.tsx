import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { type ActivityEvent, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ActivityList } from "./activity-list";

export default function ActivityPage() {
  const { project, base } = useProject();
  const { signedOut } = useSession();
  const [state, retry] = useApi<{ events: ActivityEvent[] }>(`${base}/activity?limit=100`, signedOut);
  return (
    <section aria-labelledby="activity-title">
      <h2 id="activity-title">Activity</h2>
      <p className="mb-2 text-muted-foreground">The latest memories and sources pushed to this project, newest first.</p>
      {state.status === "loading" && <Loading what="activity" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" &&
        (state.data.events.length ? (
          <ActivityList slug={project.slug} events={state.data.events} />
        ) : (
          <Alert>Nothing has been pushed yet. Memories saved with sieve_remember and sources shared from a local sieve or /mcp show up here.</Alert>
        ))}
    </section>
  );
}

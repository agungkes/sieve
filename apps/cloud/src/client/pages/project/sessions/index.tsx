import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { type SessionSummary, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { SessionList } from "./session-list";

export default function SessionsPage() {
  const { project, base } = useProject();
  const { signedOut } = useSession();
  const [state, retry] = useApi<{ sessions: SessionSummary[] }>(`${base}/sessions?limit=100`, signedOut);
  return (
    <section aria-labelledby="sessions-title">
      <h2 id="sessions-title">Your sessions</h2>
      <p className="mb-2 text-muted-foreground">
        Only you can see these. Other members, owners included, see only their own sessions. Most recent first.
      </p>
      {state.status === "loading" && <Loading what="sessions" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" &&
        (state.data.sessions.length ? (
          <SessionList slug={project.slug} sessions={state.data.sessions} />
        ) : (
          <Alert>
            <AlertTitle>No sessions yet</AlertTitle>
            <AlertDescription>
              <p>
                Sessions come from the session journal hook of your local sieve, which sends a short redacted digest of each agent session to this
                project. Set <code>SIEVE_CLOUD_SESSIONS=off</code> on a machine to stop sending them.
              </p>
            </AlertDescription>
          </Alert>
        ))}
    </section>
  );
}

import { BarChart } from "@/components/bar-chart";
import { Link } from "@/components/link";
import { NoUsage } from "@/components/no-usage";
import { useProject } from "@/components/project-layout";
import { Tile, Tiles } from "@/components/tiles";
import { Failure, Loading } from "@/components/status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { type ActivityEvent, type SessionSummary, useApi } from "@/lib/api";
import { compact, size } from "@/lib/format";
import { useSession } from "@/lib/session";
import { fillDays, kept, sum, tokens, type Usage } from "@/lib/usage";
import { ActivityList } from "@/pages/project/activity/activity-list";
import { SessionList } from "@/pages/project/sessions/session-list";

const DAYS = 30;

export default function OverviewPage() {
  const { project, base, stats } = useProject();
  const { signedOut } = useSession();
  const [usage, retryUsage] = useApi<Usage>(`${base}/usage?days=${DAYS}`, signedOut);
  const [activity, retryActivity] = useApi<{ events: ActivityEvent[] }>(`${base}/activity?limit=5`, signedOut);
  const [sessions, retrySessions] = useApi<{ sessions: SessionSummary[] }>(`${base}/sessions?limit=5`, signedOut);
  const href = (page: string) => `/projects/${encodeURIComponent(project.slug)}/${page}`;
  const reported = usage.status === "ok" && usage.data.days.length > 0;
  const days = usage.status === "ok" ? fillDays(usage.data, DAYS) : [];
  const total = sum(days);

  return (
    <>
      <section aria-labelledby="overview-title">
        <h2 id="overview-title">Last {DAYS} days</h2>
        {usage.status === "loading" && <Loading what="usage" />}
        {usage.status === "error" && <Failure error={usage.error} onRetry={retryUsage} />}
        <Tiles>
          {reported && (
            <>
              <Tile label="Tokens kept out of context" value={compact(tokens(kept(total)))} note={size(kept(total))} />
              <Tile label="Tool calls" value={compact(total.calls)} />
            </>
          )}
          {stats.status === "ok" && (
            <>
              <Tile label="Memories" value={compact(stats.data.memories)} note="all time" />
              <Tile label="Shared sources" value={compact(stats.data.sources)} note="all time" />
            </>
          )}
        </Tiles>
        {usage.status === "ok" && !reported && <NoUsage days={DAYS} />}
        {reported && (
          <>
            <BarChart title="Bytes kept out of context per day" series={["Kept out"]} bars={days.map((d) => ({ label: d.day, values: [kept(d)] }))} format={size} />
            <p className="mt-2 flex flex-wrap gap-x-4">
              <Link className={buttonVariants({ variant: "link", size: "inline" })} href={href("savings")}>
                Savings in detail
              </Link>
              <Link className={buttonVariants({ variant: "link", size: "inline" })} href={href("analytics")}>
                Tool calls per member
              </Link>
            </p>
          </>
        )}
      </section>
      <section aria-labelledby="recent-activity-title">
        <h2 id="recent-activity-title">Recent activity</h2>
        {activity.status === "loading" && <Loading what="activity" />}
        {activity.status === "error" && <Failure error={activity.error} onRetry={retryActivity} />}
        {activity.status === "ok" &&
          (activity.data.events.length ? (
            <>
              <ActivityList slug={project.slug} events={activity.data.events} />
              <Link className={buttonVariants({ variant: "link", size: "inline" })} href={href("activity")}>
                All activity
              </Link>
            </>
          ) : (
            <Alert>Nothing has been pushed to this project yet.</Alert>
          ))}
      </section>
      <section aria-labelledby="recent-sessions-title">
        <h2 id="recent-sessions-title">Your recent sessions</h2>
        {sessions.status === "loading" && <Loading what="sessions" />}
        {sessions.status === "error" && <Failure error={sessions.error} onRetry={retrySessions} />}
        {sessions.status === "ok" &&
          (sessions.data.sessions.length ? (
            <>
              <SessionList slug={project.slug} sessions={sessions.data.sessions} />
              <Link className={buttonVariants({ variant: "link", size: "inline" })} href={href("sessions")}>
                All your sessions
              </Link>
            </>
          ) : (
            <Alert>
              <AlertDescription>
                No sessions from you yet. Your local sieve sends them once cloud sync is set up; see{" "}
                <Link className={buttonVariants({ variant: "link", size: "inline" })} href={href("sessions")}>
                  Sessions
                </Link>
                .
              </AlertDescription>
            </Alert>
          ))}
      </section>
    </>
  );
}

import { useEffect, useRef } from "react";
import { Link } from "@/components/link";
import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { buttonVariants } from "@/components/ui/button";
import { type SessionDetail, useApi } from "@/lib/api";
import { plural } from "@/lib/format";
import { useSession } from "@/lib/session";
import { span } from "./session-list";

/** /projects/:slug/sessions/:id: one of your sessions and its digest. */
export default function SessionPage({ id }: { id: string }) {
  const { project, base } = useProject();
  const { signedOut } = useSession();
  const [state, retry] = useApi<SessionDetail>(`${base}/sessions/${encodeURIComponent(id)}`, signedOut);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (state.status === "ok") heading.current?.focus();
  }, [state.status]);
  const title = state.status === "ok" ? (/^now: (.*)$/m.exec(state.data.digest)?.[1] ?? "") : "";
  return (
    <section aria-labelledby="session-title" className="mt-6">
      <Link className={buttonVariants({ variant: "outline" })} href={`/projects/${encodeURIComponent(project.slug)}/sessions`}>
        Back to your sessions
      </Link>
      {state.status === "loading" && <Loading what="the session" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" && (
        <>
          <h2 id="session-title" ref={heading} tabIndex={-1} className="wrap-anywhere">
            {title || "Session without a title"}
          </h2>
          <p className="text-muted-foreground wrap-anywhere">
            {state.data.agent} · machine <code>{state.data.machine_id}</code> · {span(state.data.started_at, state.data.ended_at)} ·{" "}
            {plural(state.data.events, "event")}
          </p>
          <p className="mt-1 text-muted-foreground">Only you can see this session.</p>
          <h3>Digest</h3>
          <pre className="rounded-md border bg-card p-3 whitespace-pre-wrap wrap-anywhere">{state.data.digest}</pre>
        </>
      )}
    </section>
  );
}

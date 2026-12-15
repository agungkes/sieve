import { useState } from "react";
import { Link } from "@/components/link";
import { Page } from "@/components/page";
import { Failure, Loading } from "@/components/status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { auth, type Console, type Project, request, useApi } from "@/lib/api";
import { type OAuthStep, signedOAuthQuery } from "@/lib/oauth";
import { useSession } from "@/lib/session";

/** /oauth/project: after sign-in, the user picks the one project an MCP client's token will serve. */
export default function OAuthProjectPage() {
  const { signedOut, signOut } = useSession();
  const oauthQuery = signedOAuthQuery();
  const [state, retry] = useApi<Console>("/api/projects", signedOut);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = async (project: Project) => {
    if (!oauthQuery) return;
    setError(null);
    setBusy(project.id);
    try {
      await request("/api/oauth/project", { method: "POST", body: { project_id: project.id } });
      const next: OAuthStep = await auth("/oauth2/continue", { postLogin: true, oauth_query: oauthQuery });
      if (!next.url) throw new Error("The server did not say where to continue. Start the sign-in again from your MCP client.");
      location.assign(next.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  return (
    <Page narrow>
      <h1>Choose a project</h1>
      {!oauthQuery ? (
        <Alert variant="destructive">
          <AlertTitle>This link is incomplete.</AlertTitle>
          <AlertDescription>This page is a step of signing in an MCP client. Start the sign-in again from your MCP client.</AlertDescription>
        </Alert>
      ) : state.status === "loading" ? (
        <Loading what="your projects" />
      ) : state.status === "error" ? (
        <Failure error={state.error} onRetry={retry} />
      ) : state.data.projects.length === 0 ? (
        <>
          <p>
            An MCP client works inside one sieve project, and your account is not in any yet. Create one under{" "}
            <Link href="/projects">Projects</Link>, or ask a project owner or admin for an invite link.
          </p>
          <p className="mt-2 text-muted-foreground">Then start the sign-in again from your MCP client.</p>
        </>
      ) : (
        <>
          <p>
            The MCP client can read and write the project you pick here, and only that one. To use another project with it later, sign in
            again from the client.
          </p>
          <ul className="mt-4 grid gap-2">
            {state.data.projects.map((project) => (
              <li key={project.id}>
                <Button
                  variant="outline"
                  className="h-auto min-h-11 w-full justify-between gap-3 py-2 text-left whitespace-normal"
                  disabled={busy !== null}
                  onClick={() => choose(project)}
                >
                  <span className="wrap-anywhere">
                    {project.name} <span className="font-mono text-sm text-muted-foreground">{project.slug}</span>
                  </span>
                  <span className="text-sm text-muted-foreground">{busy === project.id ? "Opening..." : project.workspace_name}</span>
                </Button>
              </li>
            ))}
          </ul>
          <FieldError id="project-error" className="mt-2">
            {error}
          </FieldError>
        </>
      )}
      <p className="mt-4">
        <Button variant="link" size="inline" onClick={() => signOut(location.pathname + location.search)}>
          Sign out and use another account
        </Button>
      </p>
    </Page>
  );
}

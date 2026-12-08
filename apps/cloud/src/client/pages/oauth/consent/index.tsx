import { useCallback, useEffect, useState } from "react";
import { Link } from "@/components/link";
import { Page } from "@/components/page";
import { Failure, Loading } from "@/components/status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { type ApiError, auth, type Load, type Project, request } from "@/lib/api";
import { hostOf, type OAuthStep, signedOAuthQuery } from "@/lib/oauth";
import { useSession } from "@/lib/session";

type Client = { client_id: string; client_name?: string; client_uri?: string };
type Details = { client: Client; project: Project | null };

const SCOPES: Record<string, string> = {
  sieve: "Use the sieve tools in this project: save and recall memories, index shared sources and search them.",
  offline_access: "Stay connected: the client renews its access without asking you again.",
  openid: "Learn your sieve account id.",
  profile: "See your name and profile picture.",
};

/** /oauth/consent: approve or deny an MCP client for the project picked on /oauth/project. */
export default function OAuthConsentPage() {
  const { signedOut } = useSession();
  const oauthQuery = signedOAuthQuery();
  const params = new URLSearchParams(location.search);
  const clientId = params.get("client_id") ?? "";
  const scopes = (params.get("scope") ?? "").split(" ").filter(Boolean);
  const redirectUri = params.get("redirect_uri") ?? "";

  const [state, setState] = useState<Load<Details>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!oauthQuery) return;
    let live = true;
    setState({ status: "loading" });
    Promise.all([
      request<Client>(`/api/auth/oauth2/public-client?client_id=${encodeURIComponent(clientId)}`),
      request<{ session: { activeOrganizationId?: string | null } } | null>("/api/auth/get-session"),
      request<{ projects: Project[] }>("/api/projects"),
    ]).then(
      ([client, session, { projects }]) => {
        const project = projects.find((p) => p.id === session?.session.activeOrganizationId) ?? null;
        if (live) setState({ status: "ok", data: { client, project } });
      },
      (e: ApiError) => {
        if (!live) return;
        if (e.status === 401) signedOut();
        else setState({ status: "error", error: e });
      },
    );
    return () => {
      live = false;
    };
  }, [oauthQuery, clientId, attempt, signedOut]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const answer = async (accept: boolean) => {
    setError(null);
    setBusy(true);
    try {
      const next: OAuthStep = await auth("/oauth2/consent", { accept, oauth_query: oauthQuery });
      if (!next.url) throw new Error("The server did not say where to continue. Start the sign-in again from your MCP client.");
      location.assign(next.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (!oauthQuery) {
    return (
      <Page narrow>
        <h1>Approve MCP client</h1>
        <Alert variant="destructive">
          <AlertTitle>This link is incomplete.</AlertTitle>
          <AlertDescription>This page is a step of signing in an MCP client. Start the sign-in again from your MCP client.</AlertDescription>
        </Alert>
      </Page>
    );
  }
  if (state.status === "loading") {
    return (
      <Page narrow>
        <h1>Approve MCP client</h1>
        <Loading what="the client" />
      </Page>
    );
  }
  if (state.status === "error") {
    return (
      <Page narrow>
        <h1>Approve MCP client</h1>
        <Failure error={state.error} onRetry={retry} />
      </Page>
    );
  }

  const { client, project } = state.data;
  // client_uri is the client's own claim; link it only over https. logo_uri is left out on purpose: better-auth
  // never fetches it, and hotlinking a client-chosen image would let the client swap it and see who opens this page.
  const website = client.client_uri?.startsWith("https://") ? client.client_uri : null;
  return (
    <Page narrow>
      <h1 className="wrap-anywhere">Allow {client.client_name || hostOf(clientId)} into {project ? project.name : "this project"}?</h1>
      <p className="mt-2 text-muted-foreground">
        sieve cannot check who runs this client. Approve only if you just added this sieve server to an MCP client yourself.
      </p>
      <dl className="mt-4 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[auto_1fr]">
        <dt className="font-medium">Name it gives</dt>
        <dd className="wrap-anywhere">{client.client_name || "None"}</dd>
        <dt className="font-medium">Client ID from</dt>
        <dd className="font-mono wrap-anywhere">{hostOf(clientId)}</dd>
        {client.client_uri && (
          <>
            <dt className="font-medium">Website it gives</dt>
            <dd className="wrap-anywhere">{website ? <a href={website} rel="noreferrer" target="_blank">{website}</a> : client.client_uri}</dd>
          </>
        )}
        <dt className="font-medium">Sends you back to</dt>
        <dd className="font-mono wrap-anywhere">{hostOf(redirectUri)}</dd>
        <dt className="font-medium">Project</dt>
        <dd className="wrap-anywhere">
          {project ? (
            <>
              {project.name} <span className="font-mono text-sm text-muted-foreground">{project.slug}</span>
            </>
          ) : (
            "Unknown"
          )}{" "}
          <Link href={`/oauth/project${location.search}`}>Choose another</Link>
        </dd>
      </dl>
      <h2 className="mt-6">It asks to</h2>
      {scopes.length ? (
        <ul className="mt-2 list-disc pl-5">
          {scopes.map((scope) => (
            <li key={scope}>{SCOPES[scope] ?? <span className="font-mono">{scope}</span>}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2">Use the access registered for this client.</p>
      )}
      <FieldError className="mt-3">{error}</FieldError>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => answer(true)} disabled={busy || !project}>
          Approve
        </Button>
        <Button variant="outline" onClick={() => answer(false)} disabled={busy}>
          Deny
        </Button>
      </div>
    </Page>
  );
}

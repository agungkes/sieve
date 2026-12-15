import { useEffect, useState } from "react";
import { AuthForm } from "@/components/auth-form";
import { AuthLayout } from "@/components/auth-layout";
import { Page } from "@/components/page";
import { Loading } from "@/components/status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { type ApiError, type Load, request } from "@/lib/api";
import { navigate } from "@/lib/router";
import { PROJECT_KEY, useSession } from "@/lib/session";

/** `project_name` is null when the link opens the whole workspace. */
type InvitationView = { workspace_name: string; project_name: string | null; role: string; email: string; inviter_email: string; usable: boolean };

/** /invite/:id: sign in or sign up from the link, then join. The link is the credential, the email only a label. */
export default function InvitePage({ id }: { id: string }) {
  const { state, reload, signOut } = useSession();
  const me = state.status === "ok" ? state.data?.user : undefined;
  if (!me) {
    return (
      <AuthLayout title="Invitation" description="Sign in, or create an account, to use this invite link.">
        <AuthForm mode="up" invitationId={id} onSignedIn={reload} />
      </AuthLayout>
    );
  }
  return <Invitation id={id} email={me.email} signOut={signOut} />;
}

function Invitation({ id, email, signOut }: { id: string; email: string; signOut: (to?: string) => void }) {
  const [invite, setInvite] = useState<Load<InvitationView>>({ status: "loading" });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    request<InvitationView>(`/api/invitations/${encodeURIComponent(id)}`).then(
      (data) => setInvite({ status: "ok", data }),
      (e: ApiError) => setInvite({ status: "error", error: e }),
    );
  }, [id]);
  const accept = async () => {
    setError(null);
    try {
      const joined = await request<{ slug: string | null; workspace_id: string }>(`/api/invitations/${encodeURIComponent(id)}/accept`, { method: "POST", body: {} });
      if (!joined.slug) return navigate(`/workspaces/${encodeURIComponent(joined.workspace_id)}`, { replace: true });
      sessionStorage.setItem(PROJECT_KEY, joined.slug);
      navigate(`/projects/${encodeURIComponent(joined.slug)}/overview`, { replace: true });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Page narrow>
      <h1>Invitation</h1>
      {invite.status === "loading" && <Loading what="the invitation" />}
      {(invite.status === "error" || (invite.status === "ok" && !invite.data.usable)) && (
        <Alert variant="destructive">
          <AlertTitle>This invite link cannot be used.</AlertTitle>
          <AlertDescription>
            {invite.status === "error" && <p>{invite.error.message}</p>}
            <p>It has expired, been revoked or been used already. Ask the person who sent it for a new link.</p>
          </AlertDescription>
        </Alert>
      )}
      {invite.status === "ok" && invite.data.usable && (
        <>
          <p className="wrap-anywhere">
            {invite.data.inviter_email} invited <strong>{invite.data.email}</strong> to the {invite.data.project_name ? "project" : "workspace"}{" "}
            <strong>{invite.data.project_name ?? invite.data.workspace_name}</strong> as {invite.data.role}.{" "}
            {invite.data.project_name
              ? `You get this project only, not the rest of the workspace ${invite.data.workspace_name}.`
              : "You get every project in it, including ones added later."}
          </p>
          <p className="mt-2 wrap-anywhere">
            You will join as <strong>{email}</strong>; the admins there see both addresses.
          </p>
          <FieldError id="accept-error" className="mt-2">
            {error}
          </FieldError>
          <Button className="mt-3" onClick={accept}>
            Join {invite.data.project_name ?? invite.data.workspace_name}
          </Button>
        </>
      )}
      <p className="mt-2">
        <Button variant="link" size="inline" onClick={() => signOut(location.pathname)}>
          Sign out and use another account
        </Button>
      </p>
    </Page>
  );
}

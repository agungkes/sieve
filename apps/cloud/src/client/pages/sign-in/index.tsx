import { AuthForm } from "@/components/auth-form";
import { Page } from "@/components/page";
import { Alert } from "@/components/ui/alert";
import { navigate } from "@/lib/router";
import { useSession } from "@/lib/session";

/** Where to go after signing in: the ?next= path when it stays on this site, else home. */
export const nextPath = () => {
  const next = new URLSearchParams(location.search).get("next");
  return next?.startsWith("/") && !next.startsWith("//") ? next : "/";
};

export default function SignInPage() {
  const { notice, reload } = useSession();
  return (
    <Page narrow>
      <h1>sieve cloud</h1>
      <p>Memories, shared sources, members and API keys for your sieve projects.</p>
      {notice && (
        <Alert role="status" className="mt-4">
          {notice}
        </Alert>
      )}
      <AuthForm
        mode="in"
        onSignedIn={() => {
          navigate(nextPath(), { replace: true });
          reload();
        }}
      />
    </Page>
  );
}

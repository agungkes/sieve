import { AuthForm } from "@/components/auth-form";
import { AuthLayout } from "@/components/auth-layout";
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
    <AuthLayout title="Sign in" description="Memories, shared sources, members and API keys for your sieve projects.">
      {notice && (
        <Alert role="status">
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
    </AuthLayout>
  );
}

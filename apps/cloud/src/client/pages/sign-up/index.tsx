import { AuthForm } from "@/components/auth-form";
import { Page } from "@/components/page";
import { navigate } from "@/lib/router";
import { useSession } from "@/lib/session";
import { nextPath } from "@/pages/sign-in";

export default function SignUpPage() {
  const { reload } = useSession();
  return (
    <Page narrow>
      <h1>sieve cloud</h1>
      <p>Memories, shared sources, members and API keys for your sieve projects.</p>
      <AuthForm
        mode="up"
        onSignedIn={() => {
          navigate(nextPath(), { replace: true });
          reload();
        }}
      />
    </Page>
  );
}

import { AuthForm } from "@/components/auth-form";
import { AuthLayout } from "@/components/auth-layout";
import { navigate } from "@/lib/router";
import { useSession } from "@/lib/session";
import { nextPath } from "@/pages/sign-in";

export default function SignUpPage() {
  const { reload } = useSession();
  return (
    <AuthLayout title="Create your account" description="Memories, shared sources, members and API keys for your sieve projects.">
      <AuthForm
        mode="up"
        onSignedIn={() => {
          navigate(nextPath(), { replace: true });
          reload();
        }}
      />
    </AuthLayout>
  );
}

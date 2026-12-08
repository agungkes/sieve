import { type FormEvent, useState } from "react";
import { AuthForm } from "@/components/auth-form";
import { AuthLayout } from "@/components/auth-layout";
import { Page } from "@/components/page";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { auth, request } from "@/lib/api";
import { useSession } from "@/lib/session";

type Step = { name: "enter" } | { name: "confirm"; code: string } | { name: "done"; approved: boolean };

const normalize = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** /device?user_code=...: approve or deny a `sieve login` started in a terminal. */
export default function DevicePage() {
  const { state, reload, signOut } = useSession();
  const me = state.status === "ok" ? state.data?.user : undefined;
  if (!me) {
    return (
      <AuthLayout title="Sign in to sieve CLI" description="Sign in to approve the login you started with sieve login.">
        <AuthForm mode="in" onSignedIn={reload} />
      </AuthLayout>
    );
  }
  return <Approve email={me.email} signOut={signOut} />;
}

function Approve({ email, signOut }: { email: string; signOut: (to?: string) => void }) {
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get("user_code") ?? "");
  const [step, setStep] = useState<Step>({ name: "enter" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const check = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const userCode = normalize(code);
    if (!userCode) return setError("Enter the code shown in your terminal.");
    setBusy(true);
    try {
      await request(`/api/auth/device?user_code=${encodeURIComponent(userCode)}`);
      setStep({ name: "confirm", code: userCode });
    } catch {
      setError("This code is unknown or has expired. Run sieve login again for a new one.");
    } finally {
      setBusy(false);
    }
  };

  const answer = async (approve: boolean) => {
    if (step.name !== "confirm") return;
    setError(null);
    setBusy(true);
    try {
      await auth(approve ? "/device/approve" : "/device/deny", { userCode: step.code });
      setStep({ name: "done", approved: approve });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page narrow>
      <h1>Sign in to sieve CLI</h1>
      {step.name === "enter" && (
        <form onSubmit={check} noValidate>
          <Label htmlFor="device-code">Code from your terminal</Label>
          <Input
            id="device-code"
            className="mt-1 font-mono uppercase"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "device-error" : undefined}
          />
          <FieldError id="device-error" className="mt-2">
            {error}
          </FieldError>
          <Button className="mt-3" type="submit" disabled={busy}>
            Continue
          </Button>
        </form>
      )}
      {step.name === "confirm" && (
        <>
          <p className="wrap-anywhere">
            A terminal is asking to sign in to sieve as <strong>{email}</strong>. Approve only if you ran sieve login yourself and it
            shows the code <strong className="font-mono">{step.code}</strong>.
          </p>
          <p className="mt-2 text-muted-foreground">
            After approval the CLI stores a key for this machine that can list your projects and link repos to them, then ends this login
            session. You can log the machine out later under Profile.
          </p>
          <FieldError id="answer-error" className="mt-2">
            {error}
          </FieldError>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => answer(true)} disabled={busy}>
              Approve
            </Button>
            <Button variant="outline" onClick={() => answer(false)} disabled={busy}>
              Deny
            </Button>
          </div>
        </>
      )}
      {step.name === "done" && (
        <Alert variant={step.approved ? "default" : "destructive"}>
          <AlertTitle>{step.approved ? "Approved." : "Denied."}</AlertTitle>
          <AlertDescription>
            {step.approved ? "Go back to your terminal. You can close this tab." : "The terminal will report that the login was refused."}
          </AlertDescription>
        </Alert>
      )}
      <p className="mt-2">
        <Button variant="link" size="inline" onClick={() => signOut(location.pathname + location.search)}>
          Sign out and use another account
        </Button>
      </p>
    </Page>
  );
}

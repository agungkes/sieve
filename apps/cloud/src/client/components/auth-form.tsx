import { type FormEvent, useState } from "react";
import { Link } from "@/components/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ApiError, auth } from "@/lib/api";
import { type OAuthStep, signedOAuthQuery } from "@/lib/oauth";
import { useSession } from "@/lib/session";

/** Sign-in or sign-up form, used by /sign-in, /sign-up and the signed-out invite page. */
export function AuthForm({ mode, invitationId, onSignedIn }: { mode: "in" | "up"; invitationId?: string; onSignedIn: () => void }) {
  const { policy } = useSession();
  const canSignUp = policy === "open" || invitationId !== undefined;
  const [current, setCurrent] = useState<"in" | "up">(mode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signingUp = current === "up" && canSignUp;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (signingUp && !name.trim()) return setError("Enter your name. Teammates see it next to what you write.");
    if (!/^\S+@\S+$/.test(email.trim())) return setError("Enter the email address you use for sieve.");
    if (password.length < 8) return setError("The password needs at least 8 characters.");
    setBusy(true);
    // Reached from /oauth2/authorize: better-auth resumes the authorization once the session exists.
    const oauthQuery = signedOAuthQuery();
    const resume = oauthQuery ? { oauth_query: oauthQuery } : {};
    try {
      const res: OAuthStep = signingUp
        ? await auth("/sign-up/email", { name: name.trim(), email: email.trim(), password, ...resume }, invitationId ? { "x-sieve-invitation": invitationId } : undefined)
        : await auth("/sign-in/email", { email: email.trim(), password, ...resume });
      if (oauthQuery && res.redirect && res.url) return location.assign(res.url);
      onSignedIn();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "That email and password do not match an account." : (err as Error).message);
      setBusy(false);
    }
  };

  // On the invite page both forms stay on the same URL; elsewhere switching is a link between /sign-in and /sign-up.
  const toggleLabel = signingUp ? "I already have an account" : "Create an account";
  const toggleStyle = buttonVariants({ variant: "link", size: "inline" });
  const toggle = invitationId ? (
    <Button variant="link" size="inline" onClick={() => setCurrent(signingUp ? "in" : "up")}>
      {toggleLabel}
    </Button>
  ) : (
    <Link className={toggleStyle} href={signingUp ? `/sign-in${location.search}` : `/sign-up${location.search}`}>
      {toggleLabel}
    </Link>
  );

  return (
    <form onSubmit={submit} noValidate>
      <h2>{signingUp ? "Create your account" : "Sign in"}</h2>
      <FieldGroup>
        {signingUp && (
          <Field>
            <FieldLabel htmlFor="name">Name</FieldLabel>
            <Input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="email">Email</FieldLabel>
          <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="password">Password</FieldLabel>
          <Input
            id="password"
            type="password"
            autoComplete={signingUp ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby="password-hint"
          />
          <FieldDescription id="password-hint">
            At least 8 characters. There is no password reset by email: if you lose it, create a new account and ask your project admins to invite it.
          </FieldDescription>
        </Field>
        <FieldError id="auth-error">{error}</FieldError>
      </FieldGroup>
      <Button type="submit" className="mt-4" disabled={busy}>
        {busy ? "Working..." : signingUp ? "Create account" : "Sign in"}
      </Button>
      {canSignUp && <p className="mt-2">{toggle}</p>}
      {!canSignUp && <p className="mt-2 text-muted-foreground">New accounts need an invite link from a project owner or admin.</p>}
    </form>
  );
}

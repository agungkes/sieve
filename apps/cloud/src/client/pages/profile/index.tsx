import { type FormEvent, useState } from "react";
import { useShell } from "@/components/app-shell/app-shell";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { auth } from "@/lib/api";
import { Machines } from "./machines";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function NameForm() {
  const { user, refreshProjects } = useShell();
  const [name, setName] = useState(user.name);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(null);
    if (!name.trim()) return setError("Enter the name other members see.");
    try {
      await auth("/update-user", { name: name.trim() });
      setSaved("Name saved.");
      refreshProjects();
    } catch (err) {
      setError(message(err));
    }
  };
  return (
    <form onSubmit={submit} noValidate>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="profile-name">Display name</FieldLabel>
          <FieldDescription>Other members of your projects see this name next to what you save and share.</FieldDescription>
          <Input
            id="profile-name"
            autoComplete="name"
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-errormessage={error ? "name-error" : undefined}
          />
          <FieldError id="name-error">{error}</FieldError>
        </Field>
      </FieldGroup>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={name.trim() === user.name}>
          Save name
        </Button>
        <p className="text-muted-foreground" role="status">
          {saved}
        </p>
      </div>
    </form>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [revoke, setRevoke] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(null);
    if (!current) return setError("Enter your current password.");
    if (next.length < 8) return setError("The new password needs at least 8 characters.");
    setBusy(true);
    try {
      await auth("/change-password", { currentPassword: current, newPassword: next, revokeOtherSessions: revoke });
      setCurrent("");
      setNext("");
      setSaved(revoke ? "Password changed. Other devices are signed out." : "Password changed.");
    } catch (err) {
      setError(message(err) === "Invalid password" ? "The current password is not correct." : message(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="current-password">Current password</FieldLabel>
          <Input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="new-password">New password</FieldLabel>
          <FieldDescription id="new-password-hint">At least 8 characters.</FieldDescription>
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            aria-describedby="new-password-hint"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </Field>
        <div className="flex items-center gap-2">
          <input id="revoke-sessions" type="checkbox" className="size-4 accent-primary" checked={revoke} onChange={(e) => setRevoke(e.target.checked)} />
          <Label htmlFor="revoke-sessions">Sign out on my other devices</Label>
        </div>
        <FieldError id="password-error">{error}</FieldError>
      </FieldGroup>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? "Changing..." : "Change password"}
        </Button>
        <p className="text-muted-foreground" role="status">
          {saved}
        </p>
      </div>
    </form>
  );
}

export default function ProfilePage() {
  const { user } = useShell();
  return (
    <>
      <h1>Profile</h1>
      <section aria-labelledby="account-title">
        <h2 id="account-title">Account</h2>
        <dl className="mb-4">
          <dt className="font-medium">Email</dt>
          <dd className="wrap-anywhere">{user.email}</dd>
          <dd className="text-muted-foreground">You sign in with this address. It cannot be changed here.</dd>
        </dl>
        <NameForm />
      </section>
      <section aria-labelledby="password-title">
        <h2 id="password-title">Password</h2>
        <PasswordForm />
      </section>
      <Machines />
    </>
  );
}

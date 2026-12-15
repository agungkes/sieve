import { type FormEvent, useState } from "react";
import { Confirm } from "@/components/confirm";
import { CopyField } from "@/components/copy-field";
import { ItemList } from "@/components/item-list";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { type Invitation, type JoinedInvitation, request, useApi } from "@/lib/api";
import { day } from "@/lib/format";
import { useSession } from "@/lib/session";

/** Invite links for one project or a whole workspace. `api` is the URL that owns `/invitations`. */
export function Invitations({ api, kind, place, onRemove }: {
  api: string;
  kind: "project" | "workspace";
  place: string;
  onRemove: (joined: JoinedInvitation) => Promise<unknown>;
}) {
  const { signedOut: onSignedOut } = useSession();
  const [version, setVersion] = useState(0);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Invitation | null>(null);
  const [state, retry] = useApi<{ pending: Invitation[]; joined: JoinedInvitation[] }>(
    `${api}/invitations`,
    onSignedOut,
    version,
  );
  const pending = state.status === "ok" ? state.data.pending : [];
  const joined = state.status === "ok" ? state.data.joined : [];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\S+@\S+$/.test(email.trim())) return setError("Enter the email address the person will sign in with.");
    try {
      setCreated(await request<Invitation>(`${api}/invitations`, { method: "POST", body: { email: email.trim(), role } }));
      setEmail("");
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section aria-labelledby="invitations-title">
      <h2 id="invitations-title">Invitations</h2>
      <p className="mb-4 text-muted-foreground">
        {kind === "workspace" ? "A link from here opens every project in this workspace." : "A link from here opens this project only, not the rest of its workspace."}{" "}
        Nothing is emailed. Create a link here and send it yourself. Whoever opens it while signed in can join once, so send it only to that
        person; it expires after 48 hours. The email is a label: below you see who actually joined with each link.
      </p>
      <form onSubmit={submit} noValidate>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="invite-email">Email of the person to invite (a label for your records)</FieldLabel>
            <Input
              id="invite-email"
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-errormessage={error ? "invite-error" : undefined}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="invite-role">Role</FieldLabel>
            <NativeSelect id="invite-role" className="w-full" value={role} onChange={(e) => setRole(e.target.value)}>
              <NativeSelectOption value="member">member</NativeSelectOption>
              <NativeSelectOption value="admin">admin</NativeSelectOption>
            </NativeSelect>
          </Field>
          <FieldError id="invite-error">{error}</FieldError>
        </FieldGroup>
        <Button type="submit" className="mt-4">
          Create invite link
        </Button>
      </form>
      {created && (
        <Alert className="mt-4">
          <CopyField id="invite-link" label={`Invite link for ${created.email} (${created.role})`} value={`${location.origin}/invite/${created.id}`} />
          <p className="text-muted-foreground">Expires {day(created.expiresAt)}.</p>
        </Alert>
      )}
      <h3>Pending invitations</h3>
      {state.status === "loading" && <Loading what="invitations" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" &&
        (pending.length ? (
          <ItemList>
            {pending.map((i) => (
              <li key={i.id}>
                <p className="font-semibold wrap-anywhere">{i.email}</p>
                <p className="text-muted-foreground">
                  {i.role} · expires {day(i.expiresAt)}
                </p>
                <Confirm
                  label="Revoke invitation"
                  question={`Revoke the invitation for ${i.email}? The link stops working.`}
                  confirmLabel="Revoke invitation"
                  onConfirm={async () => {
                    await request(`/api/invitations/${encodeURIComponent(i.id)}`, { method: "DELETE" });
                    setVersion((v) => v + 1);
                  }}
                />
              </li>
            ))}
          </ItemList>
        ) : (
          <Alert>No pending invitations. Revoked and expired links are not listed.</Alert>
        ))}
      <h3>Joined through invite links</h3>
      {state.status === "ok" &&
        (joined.length ? (
          <ItemList>
            {joined.map((i) => (
              <li key={i.id}>
                <p className="font-semibold wrap-anywhere">
                  Invited as {i.email}, joined as {i.joined_email ?? "a deleted account"}
                </p>
                <p className="text-muted-foreground">
                  {i.joined_name && <>{i.joined_name} · </>}
                  {i.role} · joined {day(i.accepted_at)}
                  {!i.active && " · no longer a member"}
                </p>
                {i.active && (
                  <Confirm
                    label={`Remove from ${kind}`}
                    question={`Remove ${i.joined_email} from ${place}? Their API keys for ${kind === "project" ? "this project" : "every project in it"} stop working at once.`}
                    confirmLabel="Remove member"
                    onConfirm={async () => {
                      await onRemove(i);
                      setVersion((v) => v + 1);
                    }}
                  />
                )}
              </li>
            ))}
          </ItemList>
        ) : (
          <Alert>Nobody has joined through an invite link yet.</Alert>
        ))}
    </section>
  );
}

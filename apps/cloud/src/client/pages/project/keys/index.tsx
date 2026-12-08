import { type FormEvent, useState } from "react";
import { Confirm } from "@/components/confirm";
import { CopyField } from "@/components/copy-field";
import { ItemList } from "@/components/item-list";
import { useProject } from "@/components/project-layout";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { type Key, request, type User, useApi } from "@/lib/api";
import { day, isAdmin } from "@/lib/format";
import { useSession } from "@/lib/session";

const owner = (k: Key, me: User) => (k.user_id === me.id ? "you" : k.user_name ? `${k.user_name} (${k.user_email})` : "legacy key, created before accounts");

export default function KeysPage() {
  const { project, me } = useProject();
  const { signedOut: onSignedOut } = useSession();
  const base = `/api/projects/${encodeURIComponent(project.slug)}`;
  const [version, setVersion] = useState(0);
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: string; label: string; key: string } | null>(null);
  const [state, retry] = useApi<{ keys: Key[] }>(`${base}/keys`, onSignedOut, version);
  const admin = isAdmin(project.role);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setCreated(await request(`${base}/keys`, { method: "POST", body: { label } }));
      setLabel("");
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section aria-labelledby="keys-title">
      <h2 id="keys-title">API keys</h2>
      <p className="mb-4 text-muted-foreground">
        A key lets the local sieve sync and lets an agent call /mcp as you, in this project only. It stops working when it is revoked or when you leave or are
        removed from the project.
      </p>
      <form onSubmit={submit}>
        <Field>
          <FieldLabel htmlFor="key-label">Label (where the key will live)</FieldLabel>
          <Input id="key-label" maxLength={100} value={label} placeholder="work laptop" onChange={(e) => setLabel(e.target.value)} />
          <FieldError id="key-error">{error}</FieldError>
        </Field>
        <Button type="submit" className="mt-4">
          Create API key
        </Button>
      </form>
      {created && (
        <Alert className="mt-4 gap-3">
          <CopyField id="new-key" label={`New key "${created.label || created.id}"`} value={created.key} />
          <p>This is the only time the key is shown. Put it where your MCP client or the local sieve reads it, for example:</p>
          <pre className="rounded-md border bg-background p-3 whitespace-pre-wrap wrap-anywhere">{`SIEVE_CLOUD_URL=${location.origin}\nSIEVE_PROJECT_ID=${project.slug}\nSIEVE_API_KEY=${created.key}`}</pre>
          <Button variant="outline" className="justify-self-start" onClick={() => setCreated(null)}>
            I stored the key, hide it
          </Button>
        </Alert>
      )}
      <h3>{admin ? "All keys in this project" : "Your keys"}</h3>
      {state.status === "loading" && <Loading what="keys" />}
      {state.status === "error" && <Failure error={state.error} onRetry={retry} />}
      {state.status === "ok" &&
        (state.data.keys.length ? (
          <ItemList>
            {state.data.keys.map((k) => (
              <li key={k.id}>
                <p className="font-semibold wrap-anywhere">{k.label || <code>{k.id}</code>}</p>
                <p className="text-muted-foreground wrap-anywhere">
                  {admin && <>{owner(k, me)} · </>}created {day(k.created_at)} · {k.last_used_at ? `last used ${day(k.last_used_at)}` : "never used"}
                </p>
                {(admin || k.user_id === me.id) && (
                  <Confirm
                    label="Revoke key"
                    question={`Revoke "${k.label || k.id}"? Anything using it gets 401 from now on.`}
                    confirmLabel="Revoke key"
                    onConfirm={async () => {
                      await request(`${base}/keys/${k.id}`, { method: "DELETE" });
                      setVersion((v) => v + 1);
                    }}
                  />
                )}
              </li>
            ))}
          </ItemList>
        ) : (
          <Alert>{admin ? "No active keys in this project yet." : "You have no active keys in this project yet. Create one above."}</Alert>
        ))}
    </section>
  );
}

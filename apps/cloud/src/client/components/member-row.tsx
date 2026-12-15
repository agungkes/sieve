import { type FormEvent, useState } from "react";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { isAdmin, isOwner } from "@/lib/format";

/** One person in a project or workspace. Leave out `onRole`, `onRemove` or `onLeave` where the action does not apply. */
export function MemberRow(props: {
  id: string;
  name: string;
  email: string;
  /** The role this list manages, which `onRole` changes. */
  role: string;
  /** Shown after the email: the role, and where it comes from. */
  detail: string;
  mine: boolean;
  myRole: string;
  kind: "project" | "workspace";
  place: string;
  onRole?: (role: string) => Promise<unknown>;
  onRemove?: () => Promise<unknown>;
  onLeave?: () => Promise<unknown>;
}) {
  const { id, name, mine, myRole, kind, place } = props;
  const [role, setRole] = useState(props.role);
  const [error, setError] = useState<string | null>(null);
  // Mirrors the server rule: admins manage members and admins, only owners touch owners.
  const canManage = !mine && isAdmin(myRole) && (!isOwner(props.role) || isOwner(myRole));
  const roles = isOwner(myRole) ? ["member", "admin", "owner"] : ["member", "admin"];
  const keys = kind === "project" ? "this project" : "every project in it";
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await props.onRole?.(role);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <li>
      <p className="font-semibold wrap-anywhere">
        {name}
        {mine && " (you)"}
      </p>
      <p className="text-muted-foreground wrap-anywhere">
        {props.email} · {props.detail}
      </p>
      {canManage && props.onRole && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={save}>
          <Label htmlFor={`role-${id}`}>Role for {name}</Label>
          <NativeSelect id={`role-${id}`} value={role} onChange={(e) => setRole(e.target.value)}>
            {roles.map((r) => (
              <NativeSelectOption key={r} value={r}>
                {r}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button type="submit" variant="outline" disabled={role === props.role}>
            Save role
          </Button>
        </form>
      )}
      <FieldError id={`role-error-${id}`}>{error}</FieldError>
      {canManage && props.onRemove && (
        <Confirm
          label={`Remove from ${kind}`}
          question={`Remove ${name} from ${place}? Their API keys for ${keys} stop working at once.`}
          confirmLabel="Remove member"
          onConfirm={props.onRemove}
        />
      )}
      {mine && props.onLeave && (
        <Confirm
          label={`Leave ${kind}`}
          question={`Leave ${place}? Your API keys for ${keys} stop working at once, and you need a new invite to come back.`}
          confirmLabel={`Leave ${kind}`}
          onConfirm={props.onLeave}
        />
      )}
    </li>
  );
}

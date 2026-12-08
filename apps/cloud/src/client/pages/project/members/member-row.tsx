import { type FormEvent, useState } from "react";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { auth, type Member, type Project, type User } from "@/lib/api";
import { isAdmin, isOwner } from "@/lib/format";

export function MemberRow({ m, project, me, onChanged, onLeft }: { m: Member; project: Project; me: User; onChanged: () => void; onLeft: () => void }) {
  const [role, setRole] = useState(m.role);
  const [error, setError] = useState<string | null>(null);
  const mine = m.userId === me.id;
  // Mirrors the server rule: admins manage members and admins, only owners touch owners.
  const canManage = !mine && isAdmin(project.role) && (!isOwner(m.role) || isOwner(project.role));
  const roles = isOwner(project.role) ? ["member", "admin", "owner"] : ["member", "admin"];
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await auth("/organization/update-member-role", { memberId: m.id, role, organizationId: project.id });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <li>
      <p className="font-semibold wrap-anywhere">
        {m.user.name}
        {mine && " (you)"}
      </p>
      <p className="text-muted-foreground wrap-anywhere">
        {m.user.email} · {m.role}
      </p>
      {canManage && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={save}>
          <Label htmlFor={`role-${m.id}`}>Role for {m.user.name}</Label>
          <NativeSelect id={`role-${m.id}`} value={role} onChange={(e) => setRole(e.target.value)}>
            {roles.map((r) => (
              <NativeSelectOption key={r} value={r}>
                {r}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button type="submit" variant="outline" disabled={role === m.role}>
            Save role
          </Button>
        </form>
      )}
      <FieldError id={`role-error-${m.id}`}>{error}</FieldError>
      {canManage && (
        <Confirm
          label="Remove from project"
          question={`Remove ${m.user.name} from ${project.name}? Their API keys for this project stop working at once.`}
          confirmLabel="Remove member"
          onConfirm={async () => {
            await auth("/organization/remove-member", { memberIdOrEmail: m.id, organizationId: project.id });
            onChanged();
          }}
        />
      )}
      {mine && (
        <Confirm
          label="Leave project"
          question={`Leave ${project.name}? Your API keys for it stop working at once, and you need a new invite to come back.`}
          confirmLabel="Leave project"
          onConfirm={async () => {
            await auth("/organization/leave", { organizationId: project.id });
            onLeft();
          }}
        />
      )}
    </li>
  );
}

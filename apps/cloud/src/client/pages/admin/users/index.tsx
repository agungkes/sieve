import { useState } from "react";
import { Confirm } from "@/components/confirm";
import { ItemList } from "@/components/item-list";
import { Reveal } from "@/components/reveal";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { request, useApi } from "@/lib/api";
import { day, plural } from "@/lib/format";
import { useSession } from "@/lib/session";
import { BanForm } from "./ban-form";

export type AdminUser = {
  id: string;
  name: string;
  email: string;
  created_at: string;
  superadmin: boolean;
  banned: boolean;
  ban_reason: string | null;
  last_seen: number | null;
  owned: number;
  joined: number;
};
const post = (path: string, body: unknown = {}) => request(path, { method: "POST", body });

export default function AdminUsersPage() {
  const { signedOut: onSignedOut } = useSession();
  const [version, setVersion] = useState(0);
  const [state, retry] = useApi<{ users: AdminUser[] }>("/api/admin/users", onSignedOut, version);
  const reload = () => setVersion((v) => v + 1);
  if (state.status === "loading") return <Loading what="users" />;
  if (state.status === "error") return <Failure error={state.error} onRetry={retry} />;
  if (!state.data.users.length) return <Alert>No users yet.</Alert>;
  return (
    <ItemList>
      {state.data.users.map((u) => (
        <li key={u.id}>
          {/* Status badges mark real account states; the words carry the meaning, color only groups them. */}
          <p className="flex flex-wrap items-center gap-2 font-semibold wrap-anywhere">
            {u.name}
            {u.superadmin && <Badge variant="secondary">super admin</Badge>}
            {u.banned && <Badge variant="destructive">banned</Badge>}
          </p>
          <p className="text-muted-foreground wrap-anywhere">
            {u.email} · joined {day(u.created_at)} · {u.last_seen ? `last seen ${day(u.last_seen)}` : "never seen since sign-up"} · owns{" "}
            {plural(u.owned, "project")}, member of {plural(u.joined, "project")}
          </p>
          {u.banned && u.ban_reason && <p className="wrap-anywhere">Ban reason: {u.ban_reason}</p>}
          {!u.superadmin && (
            <div className="flex flex-wrap items-start gap-x-2 self-stretch">
              {u.banned ? (
                <Confirm
                  label="Unban"
                  question={`Unban ${u.email}? They can sign in again and their API keys work again.`}
                  confirmLabel="Unban user"
                  onConfirm={async () => {
                    await post(`/api/admin/users/${u.id}/unban`);
                    reload();
                  }}
                />
              ) : (
                <Reveal label="Ban">{(close) => <BanForm user={u} close={close} onDone={reload} />}</Reveal>
              )}
              <Confirm
                label="Sign out everywhere"
                question={`End every session of ${u.email}? Their API keys keep working.`}
                confirmLabel="Revoke sessions"
                onConfirm={async () => {
                  await post(`/api/admin/users/${u.id}/revoke-sessions`);
                  reload();
                }}
              />
            </div>
          )}
        </li>
      ))}
    </ItemList>
  );
}

import { useCallback, useEffect, useState } from "react";
import { Confirm } from "@/components/confirm";
import { Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { type ApiError, type Load, request } from "@/lib/api";
import { day } from "@/lib/format";

type AccountKey = { id: string; label: string; created_at: number; last_used_at: number | null };

/** Account keys from `sieve login`, one per machine. Revoking one logs that machine out of whoami and link. */
export function Machines() {
  const [keys, setKeys] = useState<Load<AccountKey[]>>({ status: "loading" });
  const load = useCallback(() => {
    request<{ keys: AccountKey[] }>("/api/account-keys").then(
      (data) => setKeys({ status: "ok", data: data.keys }),
      (error: ApiError) => setKeys({ status: "error", error }),
    );
  }, []);
  useEffect(load, [load]);
  return (
    <section aria-labelledby="machines-title">
      <h2 id="machines-title">Signed-in machines</h2>
      <p className="text-muted-foreground">
        Each sieve login creates a key for that machine. It can see your projects and link repos to them, nothing else. Project keys that
        sieve link created stay listed under each project's Settings.
      </p>
      {keys.status === "loading" && <Loading what="your machines" />}
      {keys.status === "error" && <Alert variant="destructive">{keys.error.message}</Alert>}
      {keys.status === "ok" && keys.data.length === 0 && <p className="mt-2">No machine is logged in. Run sieve login in a terminal.</p>}
      {keys.status === "ok" && keys.data.length > 0 && (
        <ul className="mt-2 divide-y rounded-md border">
          {keys.data.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="min-w-0">
                <p className="font-medium wrap-anywhere">{k.label}</p>
                <p className="text-muted-foreground">
                  Logged in {day(k.created_at)}, {k.last_used_at ? `last used ${day(k.last_used_at)}` : "not used yet"}
                </p>
              </div>
              <Confirm
                label={`Log out ${k.label}`}
                question={`Log out ${k.label}? That machine has to run sieve login again.`}
                confirmLabel="Log out machine"
                onConfirm={async () => {
                  await request(`/api/account-keys/${encodeURIComponent(k.id)}`, { method: "DELETE" });
                  load();
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

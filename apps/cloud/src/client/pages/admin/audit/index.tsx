import { OrderedItemList } from "@/components/item-list";
import { Failure, Loading } from "@/components/status";
import { Alert } from "@/components/ui/alert";
import { useApi } from "@/lib/api";
import { when } from "@/lib/format";
import { useSession } from "@/lib/session";

type AuditEntry = { id: number; actor_email: string; action: string; target_type: string; target_label: string; reason: string | null; created_at: number };

export default function AdminAuditPage() {
  const { signedOut: onSignedOut } = useSession();
  const [state, retry] = useApi<{ entries: AuditEntry[] }>("/api/admin/audit", onSignedOut);
  if (state.status === "loading") return <Loading what="the audit log" />;
  if (state.status === "error") return <Failure error={state.error} onRetry={retry} />;
  if (!state.data.entries.length) return <Alert>No super admin actions yet.</Alert>;
  return (
    <OrderedItemList>
      {state.data.entries.map((e) => (
        <li key={e.id}>
          <p className="font-semibold wrap-anywhere">
            {e.action} · {e.target_label}
          </p>
          <p className="text-muted-foreground wrap-anywhere">
            {when(e.created_at)} by {e.actor_email}
            {e.reason && <> · reason: {e.reason}</>}
          </p>
        </li>
      ))}
    </OrderedItemList>
  );
}

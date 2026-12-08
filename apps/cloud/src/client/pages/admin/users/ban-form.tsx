import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import type { AdminUser } from "./index";

const post = (path: string, body: unknown = {}) => request(path, { method: "POST", body });

export function BanForm({ user, onDone, close }: { user: AdminUser; onDone: () => void; close: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return setError("Write the reason. It is kept in the audit log.");
    try {
      await post(`/api/admin/users/${user.id}/ban`, { reason: reason.trim() });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <p className="wrap-anywhere">Ban {user.email}? They are signed out everywhere, cannot sign in, and their API keys stop working until unbanned.</p>
      <Field>
        <FieldLabel htmlFor={`ban-${user.id}`}>Reason</FieldLabel>
        <Input id={`ban-${user.id}`} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        <FieldError id={`ban-error-${user.id}`}>{error}</FieldError>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive-solid">
          Ban user
        </Button>
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

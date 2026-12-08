import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { plural } from "@/lib/format";
import type { AdminProject } from "./index";

export function DeleteProject({ project, onDone, close }: { project: AdminProject; onDone: () => void; close: () => void }) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await request(`/api/admin/projects/${project.id}`, { method: "DELETE", body: { confirm: typed } });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <p className="wrap-anywhere">
        Delete {project.name} with its {plural(project.memories, "memory", "memories")}, {plural(project.sources, "shared source")},{" "}
        {plural(project.keys, "key")} and {plural(project.members, "membership")}? This cannot be undone.
      </p>
      <Field>
        <FieldLabel htmlFor={`delete-${project.id}`} className="block">
          Type <code>{project.slug}</code> to confirm
        </FieldLabel>
        <Input id={`delete-${project.id}`} value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" />
        <FieldError id={`delete-error-${project.id}`}>{error}</FieldError>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive-solid" disabled={typed !== project.slug}>
          Delete project
        </Button>
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

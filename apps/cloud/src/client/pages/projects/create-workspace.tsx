import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { request, type Workspace } from "@/lib/api";
import { navigate } from "@/lib/router";

export function CreateWorkspace() {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) return setError("Enter a workspace name.");
    try {
      const created = await request<Workspace>("/api/workspaces", { method: "POST", body: { name: name.trim() } });
      navigate(`/workspaces/${encodeURIComponent(created.id)}`);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form onSubmit={submit} noValidate aria-labelledby="create-workspace-title">
      <h2 id="create-workspace-title">Create a workspace</h2>
      <Field>
        <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
        <Input
          id="workspace-name"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          aria-describedby="workspace-hint"
          aria-invalid={error ? true : undefined}
          aria-errormessage={error ? "create-workspace-error" : undefined}
        />
        <FieldDescription id="workspace-hint">A workspace holds projects. Everyone you invite to it can open all of them.</FieldDescription>
        <FieldError id="create-workspace-error">{error}</FieldError>
      </Field>
      <Button type="submit" variant="outline" className="mt-4">
        Create workspace
      </Button>
    </form>
  );
}

import { type FormEvent, useState } from "react";
import { useShell } from "@/components/app-shell/app-shell";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { request } from "@/lib/api";

export function CreateProject({ onCreated, autoFocus }: { onCreated: (slug: string) => void; autoFocus?: boolean }) {
  const { user, workspaces } = useShell();
  // Always offered first, so a project is never shared with a team by accident; the server creates it on first use.
  const personal = `personal_${user.id}`;
  const teams = workspaces.filter((w) => w.id !== personal);
  const [workspace, setWorkspace] = useState("");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [error, setError] = useState<string | null>(null);
  const suggested = name.toLowerCase().trim().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const s = slug || suggested;
    if (!name.trim() || !s) return setError("Enter a project name.");
    try {
      await request("/api/projects", { method: "POST", body: { name: name.trim(), slug: s, ...(workspace ? { workspace_id: workspace } : {}) } });
      onCreated(s);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form onSubmit={submit} noValidate aria-labelledby="create-title">
      <h2 id="create-title">Create a project</h2>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="project-name">Project name</FieldLabel>
          <Input id="project-name" value={name} autoFocus={autoFocus} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="project-slug">Project id</FieldLabel>
          <Input id="project-slug" value={slug} placeholder={suggested} onChange={(e) => setSlug(e.target.value)} aria-describedby="slug-hint" spellCheck={false} />
          <FieldDescription id="slug-hint">Letters, digits, _ . and -. The local sieve uses it as SIEVE_PROJECT_ID.</FieldDescription>
        </Field>
        {teams.length > 0 && (
          <Field>
            <FieldLabel htmlFor="project-workspace">Workspace</FieldLabel>
            <NativeSelect id="project-workspace" className="w-full" value={workspace} onChange={(e) => setWorkspace(e.target.value)} aria-describedby="workspace-note">
              <NativeSelectOption value="">{workspaces.find((w) => w.id === personal)?.name ?? "Personal workspace"}</NativeSelectOption>
              {teams.map((w) => (
                <NativeSelectOption key={w.id} value={w.id}>
                  {w.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <FieldDescription id="workspace-note">Everyone in the workspace can open the project.</FieldDescription>
          </Field>
        )}
        <FieldError id="create-error">{error}</FieldError>
      </FieldGroup>
      <Button type="submit" className="mt-4">
        Create project
      </Button>
    </form>
  );
}

import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { auth } from "@/lib/api";

export function CreateProject({ onCreated, autoFocus }: { onCreated: (slug: string) => void; autoFocus?: boolean }) {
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
      await auth("/organization/create", { name: name.trim(), slug: s });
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
          <FieldDescription id="slug-hint">Letters, digits, _ . and -. Local sieve-mcp uses it as SIEVE_PROJECT_ID.</FieldDescription>
        </Field>
        <FieldError id="create-error">{error}</FieldError>
      </FieldGroup>
      <Button type="submit" className="mt-4">
        Create project
      </Button>
    </form>
  );
}

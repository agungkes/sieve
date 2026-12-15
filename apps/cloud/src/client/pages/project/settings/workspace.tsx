import { useState } from "react";
import { useShell } from "@/components/app-shell/app-shell";
import { Confirm } from "@/components/confirm";
import { Link } from "@/components/link";
import { useProject } from "@/components/project-layout";
import { Field, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { request } from "@/lib/api";
import { isAdmin } from "@/lib/format";

/** Which workspace the project is in, and moving it to another one. */
export function ProjectWorkspace() {
  const { project, base, refreshProjects } = useProject();
  const { workspaces } = useShell();
  const current = workspaces.find((w) => w.id === project.workspace_id);
  const others = workspaces.filter((w) => w.id !== project.workspace_id);
  const [picked, setPicked] = useState("");
  const target = others.find((w) => w.id === picked) ?? others[0];
  return (
    <section aria-labelledby="workspace-title">
      <h2 id="workspace-title">Workspace</h2>
      <p className="text-muted-foreground wrap-anywhere">
        This project is in {current ? <Link href={`/workspaces/${encodeURIComponent(current.id)}`}>{current.name}</Link> : project.workspace_name}.
        Everyone in that workspace can open it.
      </p>
      {current && isAdmin(current.role) && target && (
        <div className="mt-3">
          <Field>
            <FieldLabel htmlFor="move-to">Move to</FieldLabel>
            <NativeSelect id="move-to" className="w-full" value={target.id} onChange={(e) => setPicked(e.target.value)}>
              {others.map((w) => (
                <NativeSelectOption key={w.id} value={w.id}>
                  {w.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Confirm
            key={`${project.workspace_id}-${target.id}`}
            label="Move project"
            question={`Move ${project.name} to ${target.name}? Everyone in ${target.name} can open it at once. People who have it only through ${current.name} lose access, and their API keys for it stop working.`}
            confirmLabel="Move project"
            onConfirm={async () => {
              await request(`${base}/move`, { method: "POST", body: { workspace_id: target.id } });
              refreshProjects();
            }}
          />
        </div>
      )}
    </section>
  );
}

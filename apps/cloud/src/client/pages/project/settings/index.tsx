import { useShell } from "@/components/app-shell/app-shell";
import { Confirm } from "@/components/confirm";
import { CopyField } from "@/components/copy-field";
import { useProject } from "@/components/project-layout";
import { request } from "@/lib/api";
import { navigate } from "@/lib/router";
import KeysPage from "@/pages/project/keys";
import { ProjectWorkspace } from "./workspace";

export default function SettingsPage() {
  const { project, me, base, refreshProjects } = useProject();
  const { workspaces } = useShell();
  // Access through the workspace ends there, so leaving only this project would change nothing.
  const guest = !workspaces.some((w) => w.id === project.workspace_id);
  return (
    <>
      <section aria-labelledby="connect-title">
        <h2 id="connect-title">Connect a local sieve</h2>
        <p className="mb-3 text-muted-foreground">
          Set these three variables where your MCP client starts sieve. The local server then syncs memories with this project, reports usage and sends
          your session digests.
        </p>
        <div className="flex flex-col gap-3">
          <CopyField id="env-url" label="SIEVE_CLOUD_URL" value={location.origin} />
          <CopyField id="env-project" label="SIEVE_PROJECT_ID" value={project.slug} />
          <div>
            <p className="font-medium">SIEVE_API_KEY</p>
            <p className="text-muted-foreground">A key you create below. It is shown once, when you create it.</p>
          </div>
        </div>
      </section>
      <KeysPage />
      <ProjectWorkspace />
      {guest && (
        <section aria-labelledby="leave-title">
          <h2 id="leave-title">Leave project</h2>
          <p className="text-muted-foreground">Your API keys for this project stop working at once, and you need a new invite to come back.</p>
          <Confirm
            label="Leave project"
            question={`Leave ${project.name}? Your API keys for it stop working at once.`}
            confirmLabel="Leave project"
            onConfirm={async () => {
              await request(`${base}/members/${encodeURIComponent(me.id)}`, { method: "DELETE" });
              refreshProjects();
              navigate("/projects");
            }}
          />
        </section>
      )}
    </>
  );
}

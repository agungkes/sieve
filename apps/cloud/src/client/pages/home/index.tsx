import { useEffect } from "react";
import { Page } from "@/components/page";
import { Loading } from "@/components/status";
import { navigate } from "@/lib/router";
import { PROJECT_KEY, WORKSPACE_KEY } from "@/lib/session";

/** "/" opens the project or workspace used last in this tab, or the project list. */
export default function HomePage() {
  useEffect(() => {
    const project = sessionStorage.getItem(PROJECT_KEY);
    const workspace = sessionStorage.getItem(WORKSPACE_KEY);
    const to = project ? `/projects/${encodeURIComponent(project)}/overview` : workspace ? `/workspaces/${encodeURIComponent(workspace)}` : "/projects";
    navigate(to, { replace: true });
  }, []);
  return (
    <Page>
      <Loading what="your projects" />
    </Page>
  );
}

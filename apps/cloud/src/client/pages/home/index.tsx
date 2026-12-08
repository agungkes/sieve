import { useEffect } from "react";
import { Page } from "@/components/page";
import { Loading } from "@/components/status";
import { navigate } from "@/lib/router";
import { PROJECT_KEY } from "@/lib/session";

/** "/" opens the last project used in this tab, or the project list. */
export default function HomePage() {
  useEffect(() => {
    const last = sessionStorage.getItem(PROJECT_KEY);
    navigate(last ? `/projects/${encodeURIComponent(last)}/overview` : "/projects", { replace: true });
  }, []);
  return (
    <Page>
      <Loading what="your projects" />
    </Page>
  );
}

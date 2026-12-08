import { Link } from "@/components/link";
import { useProject } from "@/components/project-layout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";

/** Empty state for the usage pages: where usage comes from and how to turn it on. */
export function NoUsage({ days }: { days: number }) {
  const { project } = useProject();
  return (
    <Alert className="mt-4">
      <AlertTitle>No usage reported in the last {days} days</AlertTitle>
      <AlertDescription>
        <p>
          Local sieve servers report their tool calls and the bytes they kept out of context once <code>SIEVE_CLOUD_URL</code> and{" "}
          <code>SIEVE_API_KEY</code> are set for this project.
        </p>
        <Link className={buttonVariants({ variant: "link", size: "inline" })} href={`/projects/${encodeURIComponent(project.slug)}/settings`}>
          Create an API key in Settings
        </Link>
      </AlertDescription>
    </Alert>
  );
}

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/api";

export function Failure({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  return (
    <Alert variant="destructive" className="mb-3">
      <AlertTitle>Could not load this.</AlertTitle>
      <AlertDescription>{error.message}</AlertDescription>
      {onRetry && (
        <Button variant="outline" className="mt-2 justify-self-start" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Alert>
  );
}

export const Loading = ({ what }: { what: string }) => (
  <p className="text-muted-foreground" role="status">
    Loading {what}...
  </p>
);

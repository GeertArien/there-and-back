import { Button } from "@/components/ui/button";
import { ApiError, errorMessage } from "@/lib/api";

/**
 * What a screen shows while it has nothing to show: a quiet "Loading…", or
 * the error with Retry. A 401 says nothing more here; the settings sheet asks
 * for the token.
 */
export function LoadState({
  query,
  what,
}: {
  query: { isPending: boolean; isError: boolean; error: unknown; isFetching: boolean; refetch: () => unknown };
  what: string;
}) {
  if (query.isError) {
    if (query.error instanceof ApiError && query.error.code === "unauthorized") {
      return <p className="py-10 text-muted-foreground">Waiting for the access token…</p>;
    }
    return (
      <div className="flex flex-col items-start gap-3 py-10" role="alert">
        <p>Could not load {what}.</p>
        <p className="text-sm text-muted-foreground">{errorMessage(query.error)}</p>
        <Button variant="outline" onClick={() => void query.refetch()} disabled={query.isFetching}>
          Try again
        </Button>
      </div>
    );
  }
  return (
    <p className="py-10 text-muted-foreground" aria-live="polite">
      Loading…
    </p>
  );
}

import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError, errorMessage, getTrip } from "@/lib/api";
import { checkLostTrip } from "@/lib/access";
import { authStore } from "@/lib/stores/auth";
import { toast } from "@/lib/stores/toast";

/**
 * Shown data older than this is refetched when the tab comes back into focus,
 * a fallback for when live updates are not connected.
 */
export const STALE_AFTER_MS = 30_000;

/** Failed background refreshes are reported at most this often. */
const REFRESH_TOAST_EVERY_MS = 10_000;

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      /** The screen shows this mutation's errors itself (e.g. the brief form); no toast. */
      inlineErrors?: boolean;
    };
  }
}

/** A 401 opens the settings sheet instead; a toast would only repeat it. */
const isUnauthorized = (err: unknown) => err instanceof ApiError && err.code === "unauthorized";

/**
 * The app's query client. The server is the only source of truth: a mutation
 * and every live event invalidate the trip's queries, which then refetch
 * (lib/queries/keys.ts). Defaults:
 * - errors show at once: no retries, and requests fail rather than wait when
 *   offline (networkMode "always");
 * - a failed load with nothing on screen is the screen's own message; a
 *   failed refresh with data on screen keeps the data and is one toast;
 * - a failed mutation is a toast, unless the screen shows it inline;
 * - signed in, a trip that answers 404 on a refresh is one that is no
 *   longer shared with me: no error, the calm way of lib/access.ts.
 */
export function createQueryClient(): QueryClient {
  let lastRefreshToast = 0;
  const refreshFailed = (err: unknown) => {
    const now = Date.now();
    if (now - lastRefreshToast < REFRESH_TOAST_EVERY_MS) return;
    lastRefreshToast = now;
    toast.error(errorMessage(err, "Could not refresh; showing what was loaded."));
  };
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (err, query) => {
        if (query.state.data === undefined || isUnauthorized(err)) return;
        const [scope, tripId, part] = query.queryKey;
        if (
          authStore.state.mode === "oidc" &&
          err instanceof ApiError &&
          err.code === "not_found" &&
          scope === "trip" &&
          typeof tripId === "string"
        ) {
          void checkLostTrip(client, tripId, part === "detail", (id) => getTrip(id), () => refreshFailed(err));
          return;
        }
        refreshFailed(err);
      },
    }),
    mutationCache: new MutationCache({
      onError: (err, _variables, _context, mutation) => {
        if (mutation.meta?.inlineErrors || isUnauthorized(err)) return;
        toast.error(errorMessage(err));
      },
    }),
    defaultOptions: {
      queries: {
        networkMode: "always",
        retry: false,
        staleTime: STALE_AFTER_MS,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
      },
      mutations: { networkMode: "always", retry: false },
    },
  });
  return client;
}

export const queryClient = createQueryClient();

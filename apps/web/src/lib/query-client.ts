import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError, errorMessage } from "@/lib/api";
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
 * - a failed mutation is a toast, unless the screen shows it inline.
 */
export function createQueryClient(): QueryClient {
  let lastRefreshToast = 0;
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (err, query) => {
        if (query.state.data === undefined || isUnauthorized(err)) return;
        const now = Date.now();
        if (now - lastRefreshToast < REFRESH_TOAST_EVERY_MS) return;
        lastRefreshToast = now;
        toast.error(errorMessage(err, "Could not refresh; showing what was loaded."));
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
}

export const queryClient = createQueryClient();

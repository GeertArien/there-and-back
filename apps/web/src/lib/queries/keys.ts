import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Query keys. Everything of one trip sits under `["trip", tripId]`, so one
 * invalidation refetches all of it; the trip list has its own key because
 * every trip's title shows there.
 */
export const queryKeys = {
  trips: ["trips"] as const,
  trip: (tripId: string) => ["trip", tripId] as const,
  tripDetail: (tripId: string) => ["trip", tripId, "detail"] as const,
  itineraries: (tripId: string) => ["trip", tripId, "itineraries"] as const,
  changes: (tripId: string) => ["trip", tripId, "changes"] as const,
  places: (tripId: string) => ["trip", tripId, "places"] as const,
  // Under the trip, so the trip's live events refetch it like everything else.
  place: (tripId: string, placeId: string) => ["trip", tripId, "place", placeId] as const,
};

/**
 * The server is the only source of truth: after a mutation, and on every
 * live event, the trip's queries (and the trip list) are refetched rather
 * than patched. Shown queries refetch at once, the rest when next shown.
 *
 * A query still on its first fetch (a page that just opened) is not
 * restarted by an invalidation: TanStack Query joins the fetch in flight,
 * which may have read the server before the change, and then counts it as
 * fresh. Those are invalidated once more when their fetch lands, so the
 * change is never lost.
 */
export async function invalidateTrip(client: QueryClient, tripId: string): Promise<void> {
  const filters: { queryKey: QueryKey }[] = [{ queryKey: queryKeys.trip(tripId) }, { queryKey: queryKeys.trips }];
  const firstLoads = filters
    .flatMap((f) => client.getQueryCache().findAll(f))
    .filter((q) => q.state.data === undefined && q.state.fetchStatus === "fetching");
  await Promise.all(filters.map((f) => client.invalidateQueries(f)));
  await Promise.all(
    firstLoads.map(async (q) => {
      await q.promise?.catch(() => {});
      await client.invalidateQueries({ queryKey: q.queryKey, exact: true });
    }),
  );
}

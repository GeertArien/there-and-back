import type { QueryClient } from "@tanstack/react-query";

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
 */
export function invalidateTrip(client: QueryClient, tripId: string): Promise<void> {
  return Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.trip(tripId) }),
    client.invalidateQueries({ queryKey: queryKeys.trips }),
  ]).then(() => undefined);
}

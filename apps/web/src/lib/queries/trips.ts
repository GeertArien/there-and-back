import { mutationOptions, queryOptions } from "@tanstack/react-query";
import { createTrip, getTrip, listTrips, updateBrief } from "@/lib/api";
import type { BriefPatch } from "@/lib/types";
import { invalidateTrip, queryKeys } from "./keys";

/** list_trips: every trip, newest first. */
export const tripsQuery = queryOptions({
  queryKey: queryKeys.trips,
  queryFn: ({ signal }) => listTrips(signal),
});

/** get_trip: the brief and a compact list of the itineraries. */
export const tripQuery = (tripId: string) =>
  queryOptions({
    queryKey: queryKeys.tripDetail(tripId),
    queryFn: ({ signal }) => getTrip(tripId, signal),
  });

/** create_trip, title only; the screen goes to the new trip on success. */
export const createTripMutation = mutationOptions({
  mutationKey: ["create_trip"],
  mutationFn: (title: string) => createTrip({ title }),
  onSuccess: (_result, _title, _ctx, { client }) => client.invalidateQueries({ queryKey: queryKeys.trips }),
});

/**
 * update_brief. The form shows errors inline (an origin that cannot be found
 * belongs next to the origin field), so no toast.
 */
export const updateBriefMutation = mutationOptions({
  mutationKey: ["update_brief"],
  mutationFn: ({ tripId, patch }: { tripId: string; patch: BriefPatch }) => updateBrief(tripId, patch),
  meta: { inlineErrors: true },
  onSuccess: (_result, { tripId }, _ctx, { client }) => invalidateTrip(client, tripId),
});

import { mutationOptions, queryOptions, type QueryClient } from "@tanstack/react-query";
import {
  ApiError,
  chooseItinerary,
  copyItinerary,
  deleteItinerary,
  errorMessage,
  getItinerary,
  listItineraries,
  undoChange,
  updateItinerary,
} from "@/lib/api";
import { toast } from "@/lib/stores/toast";
import type { ItineraryView } from "@/lib/types";
import { invalidateTrip, queryKeys } from "./keys";
import { offerUndo } from "./undo";

/**
 * A trip's itineraries in full (stops with dates, summary with legs,
 * violations) and with each leg's geometry, for the maps. `list_itineraries`
 * with `detail=full` leaves geometry out and has no option to include it, so
 * this lists the ids and then reads each itinerary with
 * `includeGeometry=true`, in parallel. One that was deleted in between is
 * left out rather than failing the list.
 */
export const itinerariesQuery = (tripId: string) =>
  queryOptions({
    queryKey: queryKeys.itineraries(tripId),
    queryFn: async ({ signal }): Promise<ItineraryView[]> => {
      const compact = await listItineraries(tripId, signal);
      const full = await Promise.all(
        compact.map((it) =>
          getItinerary(it.id, { includeGeometry: true, signal }).catch((err: unknown) => {
            if (err instanceof ApiError && err.code === "not_found") return null;
            throw err;
          }),
        ),
      );
      return full.filter((it): it is ItineraryView => it !== null);
    },
  });

interface Target {
  tripId: string;
  itineraryId: string;
}

const refresh = (client: QueryClient, { tripId }: { tripId: string }) => invalidateTrip(client, tripId);

/** choose_itinerary: chosen false clears the choice; choosing moves it from any other. */
export const chooseMutation = mutationOptions({
  mutationKey: ["choose_itinerary"],
  mutationFn: ({ itineraryId, chosen }: Target & { chosen: boolean }) => chooseItinerary(itineraryId, chosen),
  onSuccess: (_r, vars, _ctx, { client }) => refresh(client, vars),
});

/** copy_itinerary, under the given name; the notice offers Undo. Used by Itineraries and the itinerary's page. */
export const copyMutation = mutationOptions({
  mutationKey: ["copy_itinerary"],
  mutationFn: ({ itineraryId, name }: Target & { name: string }) => copyItinerary(itineraryId, name),
  onSuccess: async (result, vars, _ctx, { client }) => {
    await refresh(client, vars);
    offerUndo(client, vars.tripId, `Copied as "${vars.name}".`, result.changeId);
  },
});

/** update_itinerary: a new name. */
export const renameMutation = mutationOptions({
  mutationKey: ["update_itinerary"],
  mutationFn: ({ itineraryId, name }: Target & { name: string }) => updateItinerary(itineraryId, { name }),
  onSuccess: (_r, vars, _ctx, { client }) => refresh(client, vars),
});

/**
 * delete_itinerary, after the screen has asked. The notice offers Undo,
 * which undoes exactly this change.
 */
export const deleteMutation = mutationOptions({
  mutationKey: ["delete_itinerary"],
  mutationFn: ({ itineraryId }: Target & { name: string }) => deleteItinerary(itineraryId),
  onSuccess: async (result, vars, _ctx, { client }) => {
    await refresh(client, vars);
    toast.info(`Deleted "${vars.name}".`, {
      label: "Undo",
      run: () => {
        undoChange(vars.tripId, result.changeId).then(
          () => refresh(client, vars),
          (err: unknown) => toast.error(errorMessage(err)),
        );
      },
    });
  },
});

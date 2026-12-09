import { mutationOptions, queryOptions, type QueryClient } from "@tanstack/react-query";
import { addIdea, addStop, findPlace, moveStop, removeIdea, removeStop, updateIdea, updatePlace, updateStop } from "@/lib/api";
import { nights } from "@/lib/format";
import type { IdeaInput, IdeaPatch, PlacePatch, StopInput } from "@/lib/stop-types";
import { toast } from "@/lib/stores/toast";
import { invalidateTrip } from "./keys";
import { offerUndo } from "./undo";

// Stops, their places and ideas. Like every mutation in the app, each one
// refetches the trip when it succeeds (the server is the truth; the refetch
// brings the new legs, totals and violations) and only then resolves, so a
// screen showing a temporary order can keep it until the real one is there.
// Its notice offers Undo for exactly that change.

interface Trip {
  tripId: string;
}

/**
 * After a change: refetch, offer Undo, and say what the server added to its
 * answer (`notices`, e.g. that a place the trip already had kept its own
 * description) as quiet notices of their own.
 */
export async function done(client: QueryClient, tripId: string, notice: string, changeId: string, notices?: string[]): Promise<void> {
  await invalidateTrip(client, tripId);
  offerUndo(client, tripId, notice, changeId);
  for (const extra of notices ?? []) toast.info(extra);
}

/** find_place, for the suggestions under a place name. Matches rarely change; kept for a while. */
export const placesQuery = (query: string, country?: string) =>
  queryOptions({
    queryKey: ["places", query.trim().toLowerCase(), country?.toUpperCase() ?? ""] as const,
    queryFn: ({ signal }) => findPlace(query.trim(), { ...(country ? { country } : {}), limit: 5, signal }),
    staleTime: 10 * 60_000,
  });

export interface MoveVars extends Trip {
  stopId: string;
  placeName: string;
  /** 0-based, stops and connections counted together (decision 58). */
  position: number;
  /** Its number among the stops after the move, for the notice; the position when left out (no connections). */
  stopNumber?: number;
}

/**
 * move_stop within the stop's itinerary: the same stop (same id), to a 0-based
 * position. Moving a stop into another itinerary is the assistant's to do
 * (it mixes); by hand, the web app only reorders.
 */
export const moveStopMutation = mutationOptions({
  mutationKey: ["move_stop"],
  mutationFn: ({ stopId, position }: MoveVars) => moveStop(stopId, { position }),
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, `Moved ${vars.placeName} to stop ${vars.stopNumber ?? vars.position + 1}.`, result.changeId, result.notices),
});

/** update_stop with only the nights: the stepper's requests. Errors are a toast. */
export const stopNightsMutation = mutationOptions({
  mutationKey: ["update_stop", "nights"],
  mutationFn: ({ stopId, nights: n }: Trip & { stopId: string; placeName: string; nights: number }) =>
    updateStop(stopId, { nights: n }),
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, `${vars.placeName}: ${nights(vars.nights)}.`, result.changeId, result.notices),
});

/**
 * update_place from the place sheet: the place's name (with its looked-up
 * coordinates) and description. The place is shared, so this changes it in
 * every itinerary that uses it. Errors show in the sheet.
 */
export const updatePlaceMutation = mutationOptions({
  mutationKey: ["update_place"],
  mutationFn: ({ placeId, patch }: Trip & { placeId: string; placeName: string; patch: PlacePatch }) =>
    updatePlace(placeId, patch),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, `Saved ${vars.patch.name ?? vars.placeName}.`, result.changeId),
});

/** add_stop, appended. Errors show in the form. */
export const addStopMutation = mutationOptions({
  mutationKey: ["add_stop"],
  mutationFn: ({ itineraryId, input }: Trip & { itineraryId: string; itineraryName: string; input: StopInput }) =>
    addStop(itineraryId, input),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, `Added ${vars.input.placeName} to "${vars.itineraryName}".`, result.changeId, result.notices),
});

/** remove_stop, after the screen has asked. */
export const removeStopMutation = mutationOptions({
  mutationKey: ["remove_stop"],
  mutationFn: ({ stopId }: Trip & { stopId: string; placeName: string }) => removeStop(stopId),
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, `Removed ${vars.placeName}.`, result.changeId, result.notices),
});

/** add_idea, at the stop's place. Errors show in the form (a link that is not http(s) belongs next to the link). */
export const addIdeaMutation = mutationOptions({
  mutationKey: ["add_idea"],
  mutationFn: ({ placeId, input }: Trip & { placeId: string; input: IdeaInput }) => addIdea(placeId, input),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, `Added "${vars.input.title}".`, result.changeId),
});

/** update_idea from the idea form. Errors show in the form. */
export const updateIdeaMutation = mutationOptions({
  mutationKey: ["update_idea"],
  mutationFn: ({ ideaId, patch }: Trip & { ideaId: string; title: string; patch: IdeaPatch }) => updateIdea(ideaId, patch),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, `Saved "${vars.patch.title ?? vars.title}".`, result.changeId),
});

/** update_idea, only bookAhead: the quick toggle. Errors are a toast. */
export const bookAheadMutation = mutationOptions({
  mutationKey: ["update_idea", "bookAhead"],
  mutationFn: ({ ideaId, bookAhead }: Trip & { ideaId: string; title: string; bookAhead: boolean }) =>
    updateIdea(ideaId, { bookAhead }),
  onSuccess: (result, vars, _ctx, { client }) =>
    done(
      client,
      vars.tripId,
      vars.bookAhead ? `"${vars.title}" is to book ahead.` : `"${vars.title}" no longer to book ahead.`,
      result.changeId,
    ),
});

/** remove_idea: no question first; the notice offers Undo. */
export const removeIdeaMutation = mutationOptions({
  mutationKey: ["remove_idea"],
  mutationFn: ({ ideaId }: Trip & { ideaId: string; title: string }) => removeIdea(ideaId),
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, `Removed "${vars.title}".`, result.changeId),
});

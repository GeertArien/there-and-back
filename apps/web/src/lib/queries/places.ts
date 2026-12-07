import { mutationOptions, queryOptions } from "@tanstack/react-query";
import {
  addPlaceComment,
  createPlace,
  deletePlace,
  getPlace,
  listPlaces,
  removePlaceComment,
  updatePlace,
  updatePlaceComment,
} from "@/lib/api";
import type { PlaceInput } from "@/lib/stop-types";
import { queryKeys } from "./keys";
import { done } from "./stops";

// The trip's places (decision 48) and their comments. Their ideas use the
// idea mutations in stops.ts, which take a place. Like every mutation in the
// app, each refetches the trip and then offers Undo for exactly its change.

interface Trip {
  tripId: string;
}

/** list_places: starred first, then by name, as the server sorts them. */
export const placesListQuery = (tripId: string) =>
  queryOptions({
    queryKey: queryKeys.places(tripId),
    queryFn: ({ signal }) => listPlaces(tripId, signal),
  });

/** get_place, with its ideas and comments. */
export const placeQuery = (tripId: string, placeId: string) =>
  queryOptions({
    queryKey: queryKeys.place(tripId, placeId),
    queryFn: ({ signal }) => getPlace(placeId, signal),
  });

/**
 * create_place. Errors show in the form; a place the trip already has
 * (conflict with `details.placeId`) is opened instead by the screen.
 */
export const createPlaceMutation = mutationOptions({
  mutationKey: ["create_place"],
  mutationFn: ({ tripId, input }: Trip & { input: PlaceInput }) => createPlace(tripId, input),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, `Added ${result.place.name} to Places.`, result.changeId),
});

/** update_place with only the star, from the list or the place's page. Errors are a toast. */
export const starPlaceMutation = mutationOptions({
  mutationKey: ["update_place", "starred"],
  mutationFn: ({ placeId, starred }: Trip & { placeId: string; name: string; starred: boolean }) => updatePlace(placeId, { starred }),
  onSuccess: (result, vars, _ctx, { client }) =>
    done(client, vars.tripId, vars.starred ? `Starred ${vars.name}.` : `${vars.name} is no longer starred.`, result.changeId),
});

/** delete_place, after the screen has asked; only a place no itinerary uses. */
export const deletePlaceMutation = mutationOptions({
  mutationKey: ["delete_place"],
  mutationFn: ({ placeId }: Trip & { placeId: string; name: string }) => deletePlace(placeId),
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, `Deleted ${vars.name}.`, result.changeId),
});

/** add_place_comment. Errors show in the form. */
export const addCommentMutation = mutationOptions({
  mutationKey: ["add_place_comment"],
  mutationFn: ({ placeId, text }: Trip & { placeId: string; name: string; text: string }) => addPlaceComment(placeId, text),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, `Added your comment on ${vars.name}.`, result.changeId),
});

/** update_place_comment. Errors show in the form. */
export const updateCommentMutation = mutationOptions({
  mutationKey: ["update_place_comment"],
  mutationFn: ({ commentId, text }: Trip & { commentId: string; text: string }) => updatePlaceComment(commentId, text),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, "Saved the comment.", result.changeId),
});

/** remove_place_comment: no question first; the notice offers Undo, as for ideas. */
export const removeCommentMutation = mutationOptions({
  mutationKey: ["remove_place_comment"],
  mutationFn: ({ commentId }: Trip & { commentId: string }) => removePlaceComment(commentId),
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, "Removed the comment.", result.changeId),
});

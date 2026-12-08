import { mutationOptions, queryOptions } from "@tanstack/react-query";
import {
  addPlaceComment,
  createPlace,
  deletePlace,
  getPlace,
  listPlaces,
  refreshPlaceImages,
  removePlaceComment,
  updatePlace,
  updatePlaceComment,
} from "@/lib/api";
import { starsNotice } from "@/lib/stars";
import type { PlaceInput, PlacePatch } from "@/lib/stop-types";
import { toast } from "@/lib/stores/toast";
import { invalidateTrip, queryKeys } from "./keys";
import { done } from "./stops";

// The trip's places (decision 48) and their comments. Their ideas use the
// idea mutations in stops.ts, which take a place. Like every mutation in the
// app, each refetches the trip and then offers Undo for exactly its change.

interface Trip {
  tripId: string;
}

/** list_places: most stars first, then by name; the Places list groups them itself (lib/place-groups.ts). */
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

/** update_place with only the stars (0 to 3), from the list or the place's page. Errors are a toast. */
export const starsMutation = mutationOptions({
  mutationKey: ["update_place", "stars"],
  // One after the other, so quick taps land on the server in the order they were made.
  scope: { id: "place-stars" },
  mutationFn: ({ placeId, stars }: Trip & { placeId: string; name: string; stars: number }) => updatePlace(placeId, { stars }),
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, starsNotice(vars.name, vars.stars), result.changeId),
});

/**
 * update_place with only the region: typed text stays until the place
 * moves; null has the region and country looked up again. Errors show in
 * the form.
 */
export const regionMutation = mutationOptions({
  mutationKey: ["update_place", "region"],
  mutationFn: ({ placeId, region }: Trip & { placeId: string; name: string; region: string | null }) =>
    updatePlace(placeId, { region }),
  meta: { inlineErrors: true },
  onSuccess: (result, vars, _ctx, { client }) =>
    done(
      client,
      vars.tripId,
      vars.region === null ? `${vars.name}'s region will be looked up again.` : `${vars.name} is now listed under ${vars.region}.`,
      result.changeId,
    ),
});

/** What a person does with one of a place's pictures. */
export type PictureChange =
  | { kind: "cover"; url: string }
  | { kind: "hide"; url: string; hidden: string[]; cover: string | null }
  | { kind: "show"; url: string; hidden: string[] };

/** The update_place patch for a picture change; hidden pictures go as the whole list, as the tool takes them. */
export function picturePatch(change: PictureChange): PlacePatch {
  switch (change.kind) {
    case "cover":
      return { coverImageUrl: change.url };
    case "hide":
      // A hidden picture cannot stay the cover; the next one takes its place.
      return {
        hiddenImageUrls: [...new Set([...change.hidden, change.url])],
        ...(change.cover === change.url ? { coverImageUrl: null } : {}),
      };
    case "show":
      return { hiddenImageUrls: change.hidden.filter((u) => u !== change.url) };
  }
}

const PICTURE_NOTICE: Record<PictureChange["kind"], (name: string) => string> = {
  cover: (name) => `New cover picture for ${name}.`,
  hide: (name) => `Hid a picture of ${name}.`,
  show: (name) => `Showing a hidden picture of ${name} again.`,
};

/** update_place with a picture: the cover, or which are hidden. Errors are a toast. */
export const pictureMutation = mutationOptions({
  mutationKey: ["update_place", "pictures"],
  mutationFn: ({ placeId, change }: Trip & { placeId: string; name: string; change: PictureChange }) =>
    updatePlace(placeId, picturePatch(change)),
  onSuccess: (result, vars, _ctx, { client }) => done(client, vars.tripId, PICTURE_NOTICE[vars.change.kind](vars.name), result.changeId),
});

/**
 * refresh_place_images: the place's pictures are looked up again in the
 * background. It changes no plan, so there is nothing to undo; the pictures
 * arrive with the live refresh that follows.
 */
export const refreshPicturesMutation = mutationOptions({
  mutationKey: ["refresh_place_images"],
  mutationFn: ({ placeId }: Trip & { placeId: string; name: string }) => refreshPlaceImages(placeId),
  onSuccess: async (_result, vars, _ctx, { client }) => {
    await invalidateTrip(client, vars.tripId);
    toast.info(`Looking for pictures of ${vars.name} again.`);
  },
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

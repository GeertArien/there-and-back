// The API's shapes for stops, ideas and places, as the tools take and answer
// them (packages/core/src/tools/stop-tools.ts, place-tools.ts and
// change-tools.ts). Kept next to lib/types.ts rather than in it, so work on
// other parts of the app does not edit the same lines.
import type { IdeaKind } from "@there-and-back/core";
import type { ConnectionEndInput, ConnectionMode, ItineraryMutationResult, ItineraryView, PlaceMutationResult } from "@/lib/types";

/** `move_stop`: the target itinerary, and the one it left when it changed itinerary. */
export interface MoveStopResult extends ItineraryMutationResult {
  fromItinerary?: ItineraryView;
}

/** `add_idea` answers the place the idea went to, and the new idea's id. */
export interface AddIdeaResult extends PlaceMutationResult {
  ideaId: string;
}

/** `add_place_comment` answers the place and the new comment's id. */
export interface AddCommentResult extends PlaceMutationResult {
  commentId: string;
}

/** `delete_place` */
export interface DeletePlaceResult {
  changeId: string;
  tripId: string;
  deletedPlaceId: string;
}

/** The `create_place` input, less the trip. Without lat and lon the server looks the name up. */
export interface PlaceInput {
  name: string;
  lat?: number;
  lon?: number;
  country?: string;
  description?: string;
}

/** A `find_place` match: a name looked up in the world. */
export interface PlaceMatch {
  name: string;
  label: string;
  lat: number;
  lon: number;
  country?: string;
}

/**
 * The `add_stop` input, less the itinerary (it is in the path). The server
 * uses the trip's own place of that name or at that spot when there is one;
 * `description` only counts for a place that is new to the trip.
 */
export interface StopInput {
  placeName: string;
  lat?: number;
  lon?: number;
  country?: string;
  nights: number;
  description?: string;
  position?: number;
}

/** The `update_stop` input: nights, or another place for the stop; leave out what stays the same. */
export interface StopPatch {
  nights?: number;
  placeId?: string;
  placeName?: string;
  lat?: number;
  lon?: number;
  country?: string;
}

/** The `update_place` input: changes the place in every itinerary that uses it. */
export interface PlacePatch {
  name?: string;
  lat?: number;
  lon?: number;
  description?: string;
  /** 0 to 3: 3 must see, 2 want to, 1 maybe (decision 56). */
  stars?: number;
  /** Typed by a person, it stays until the place moves; null has it looked up again. */
  region?: string | null;
  country?: string | null;
  /** One of the place's pictures to show first; null goes back to the first. */
  coverImageUrl?: string | null;
  /** The whole list of hidden pictures. */
  hiddenImageUrls?: string[];
}

/** The `add_idea` input, less the place. */
export interface IdeaInput {
  title: string;
  note?: string;
  link?: string;
  /** see | eat | do | transport | other (decision 58); the server takes "other" when left out. */
  kind?: IdeaKind;
  bookAhead?: boolean;
}

/** The `update_idea` input; `link: null` removes the link. */
export type IdeaPatch = Partial<Omit<IdeaInput, "link">> & { link?: string | null };

/**
 * Where a connection goes in the itinerary's sequence (decision 59): a
 * 0-based position counting stops and connections together, or right after
 * or before a stop. None of them: at the end, on the way home.
 */
export interface ItemPlacement {
  position?: number;
  afterStopId?: string;
  beforeStopId?: string;
}

/** The `add_connection` input, less the itinerary (it is in the path). Each end is `{ placeId }` or `{ placeName, lat?, lon?, country? }`. */
export interface ConnectionInput extends ItemPlacement {
  from: ConnectionEndInput;
  to: ConnectionEndInput;
  mode: ConnectionMode;
  name: string;
  /** From the operator's timetable; null = not known yet. */
  durationMinutes?: number | null;
  nightsOnBoard?: number;
  link?: string | null;
  note?: string;
}

/** The `update_connection` input: leave out what stays the same; `link: null` removes the link. */
export type ConnectionPatch = Partial<Omit<ConnectionInput, keyof ItemPlacement>>;

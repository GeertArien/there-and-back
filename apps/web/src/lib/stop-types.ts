// The API's shapes for stops, ideas and places, as the tools take and answer
// them (packages/core/src/tools/stop-tools.ts and change-tools.ts). Kept next
// to lib/types.ts rather than in it, so work on other parts of the app does
// not edit the same lines.
import type { ItineraryMutationResult, ItineraryView } from "@/lib/types";

/** `move_stop`: the target itinerary, and the one it left when it changed itinerary. */
export interface MoveStopResult extends ItineraryMutationResult {
  fromItinerary?: ItineraryView;
}

/** `add_idea` also answers the new idea's id. */
export interface AddIdeaResult extends ItineraryMutationResult {
  ideaId: string;
}

/** A `find_place` match. */
export interface PlaceMatch {
  name: string;
  label: string;
  lat: number;
  lon: number;
  country?: string;
}

/** The `add_stop` input, less the itinerary (it is in the path). */
export interface StopInput {
  placeName: string;
  lat?: number;
  lon?: number;
  country?: string;
  nights: number;
  reason?: string;
  position?: number;
}

/** The `update_stop` input; leave out what stays the same. */
export interface StopPatch {
  placeName?: string;
  lat?: number;
  lon?: number;
  country?: string;
  nights?: number;
  reason?: string;
}

/** The `add_idea` input. */
export interface IdeaInput {
  title: string;
  note?: string;
  link?: string;
  bookAhead?: boolean;
}

/** The `update_idea` input; `link: null` removes the link. */
export type IdeaPatch = Partial<Omit<IdeaInput, "link">> & { link?: string | null };

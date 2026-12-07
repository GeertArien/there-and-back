// Paths of the pages that sit under the Route view without being one of its
// sections: an itinerary's own page, its "To book ahead" list, a leg, a
// stop's page and a place's page. All are routes, so a reload or a shared
// link lands on them.
import { tripPath } from "@/lib/views";

/** The Itineraries section: the list of the trip's itineraries. */
export const itinerariesPath = (tripId: string) => tripPath(tripId, "route", "itineraries");

/** The Places section: the list of the trip's places. */
export const placesPath = (tripId: string) => tripPath(tripId, "route", "places");

export const stopPath = (tripId: string, stopId: string) =>
  `${tripPath(tripId, "route")}/stops/${encodeURIComponent(stopId)}`;

export const placePath = (tripId: string, placeId: string) => `${placesPath(tripId)}/${encodeURIComponent(placeId)}`;

export const itineraryPath = (tripId: string, itineraryId: string) =>
  `${itinerariesPath(tripId)}/${encodeURIComponent(itineraryId)}`;

/** A leg of an itinerary, by its index in the server's summary (0 = from the origin). */
export const legPath = (tripId: string, itineraryId: string, legIndex: number) =>
  `${itineraryPath(tripId, itineraryId)}/legs/${legIndex}`;

export const bookAheadPath = (tripId: string, itineraryId: string) => `${itineraryPath(tripId, itineraryId)}/book-ahead`;

/** Router state a link to these pages carries, so their back link returns where it came from. */
export interface FromState {
  from?: string;
  /** What the back link says, when the path alone does not tell (an itinerary's name). */
  label?: string;
}

/** The state of a link to an itinerary's page; `edit` opens it with the stops ready to edit. */
export interface ItineraryLinkState extends FromState {
  edit?: boolean;
}

/** The back link: to where the page was opened from, else to `fallback` (Itineraries unless given). */
export function backTarget(
  tripId: string,
  state: unknown,
  fallback: { to: string; label: string } = { to: itinerariesPath(tripId), label: "Itineraries" },
): { to: string; label: string } {
  const s = state as FromState | null;
  const from = typeof s?.from === "string" ? s.from : null;
  if (!from) return fallback;
  const path = from.split(/[?#]/)[0]!;
  const label =
    typeof s?.label === "string" && s.label
      ? s.label
      : path.endsWith("/itineraries")
        ? "Itineraries"
        : path.endsWith("/places")
          ? "Places"
          : path.endsWith("/book-ahead")
            ? "To book ahead"
            : path.includes("/stops/") || path.includes("/legs/")
              ? "Back"
              : path.includes("/places/")
                ? "Place"
                : path.includes("/itineraries/")
                  ? "Itinerary"
                  : "Route";
  return { to: from, label };
}

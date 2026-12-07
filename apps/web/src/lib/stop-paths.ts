// Paths of the pages that sit under the Route view without being one of its
// sections: an itinerary's own page, its "To book ahead" list and a stop's
// detail. All are routes, so a reload or a shared link lands on them.
import { tripPath } from "@/lib/views";

export const stopPath = (tripId: string, stopId: string) =>
  `${tripPath(tripId, "route")}/stops/${encodeURIComponent(stopId)}`;

export const itineraryPath = (tripId: string, itineraryId: string) =>
  `${tripPath(tripId, "route")}/itineraries/${encodeURIComponent(itineraryId)}`;

/** A leg of an itinerary, by its index in the server's summary (0 = from the origin). */
export const legPath = (tripId: string, itineraryId: string, legIndex: number) =>
  `${itineraryPath(tripId, itineraryId)}/legs/${legIndex}`;

export const bookAheadPath =(tripId: string, itineraryId: string) => `${itineraryPath(tripId, itineraryId)}/book-ahead`;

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

/** The back link: to where the page was opened from, else to `fallback` (Options unless given). */
export function backTarget(
  tripId: string,
  state: unknown,
  fallback: { to: string; label: string } = { to: tripPath(tripId, "route", "options"), label: "Options" },
): { to: string; label: string } {
  const s = state as FromState | null;
  const from = typeof s?.from === "string" ? s.from : null;
  if (!from) return fallback;
  const path = from.split(/[?#]/)[0]!;
  const label =
    typeof s?.label === "string" && s.label
      ? s.label
      : path.endsWith("/options")
        ? "Options"
        : path.endsWith("/book-ahead")
          ? "To book ahead"
          : path.includes("/stops/")
            ? "Back"
            : path.includes("/itineraries/")
              ? "Itinerary"
              : "Route";
  return { to: from, label };
}

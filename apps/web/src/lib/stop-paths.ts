// Paths of the pages that sit under the Route view without being one of its
// sections: a stop's detail and an itinerary's "To book ahead" list. Both are
// routes, so a reload or a shared link lands on them.
import { tripPath } from "@/lib/views";

export const stopPath = (tripId: string, stopId: string) =>
  `${tripPath(tripId, "route")}/stops/${encodeURIComponent(stopId)}`;

export const bookAheadPath = (tripId: string, itineraryId: string) =>
  `${tripPath(tripId, "route")}/itineraries/${encodeURIComponent(itineraryId)}/book-ahead`;

/** Router state a link to these pages carries, so their back link returns where it came from. */
export interface FromState {
  from?: string;
}

/** The back link: to where the page was opened from, else to Compare. */
export function backTarget(tripId: string, state: unknown): { to: string; label: string } {
  const from = typeof (state as FromState | null)?.from === "string" ? (state as FromState).from! : null;
  if (!from) return { to: tripPath(tripId, "route", "compare"), label: "Compare" };
  const path = from.split(/[?#]/)[0]!;
  const label = path.endsWith("/mix")
    ? "Mix"
    : path.endsWith("/compare")
      ? "Compare"
      : path.endsWith("/book-ahead")
        ? "To book ahead"
        : path.includes("/stops/")
          ? "Back"
          : "Route";
  return { to: from, label };
}

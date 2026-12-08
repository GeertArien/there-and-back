// What the itinerary's map says when a marker or a leg is clicked, in the
// app's own words (lib/travel.ts for the legs), worked out apart from
// Leaflet so it can be tested.
import { nights, shortRange } from "@/lib/format";
import { ORIGIN_KEY, type MapPopup, type RouteShape } from "@/lib/route-shape";
import { legText, type TransportMode } from "@/lib/travel";
import type { ItineraryView, Leg, StopView } from "@/lib/types";

/** "2. Oxford", "3 nights · 5–8 Jul", a link to the stop's page, and the place's cover when it has one. */
export function stopPopup(
  stop: Pick<StopView, "placeName" | "nights" | "arrivalDate" | "departureDate"> & { image?: StopView["image"] },
  number: number,
  href: string,
): MapPopup {
  const stay = stop.arrivalDate && stop.departureDate ? ` · ${shortRange(stop.arrivalDate, stop.departureDate)}` : "";
  const popup: MapPopup = { title: `${number}. ${stop.placeName}`, detail: [`${nights(stop.nights)}${stay}`], link: { href, label: "Open stop" } };
  const image = stop.image;
  if (image) {
    popup.image = {
      src: image.thumbUrl,
      credit: [image.credit.trim() || "Unknown author", image.license].filter(Boolean).join(", "),
    };
  }
  return popup;
}

/** The origin: where the route starts and ends; nothing to open. */
export function originPopup(name: string): MapPopup {
  return { title: name, detail: ["Where the route starts and ends"] };
}

/** "Rye → Oxford", "2 h 58 driving · 237 km + car shuttle train 35 min", and a link to the leg's page. */
export function legPopup(leg: Leg, mode: TransportMode, href: string): MapPopup {
  return { title: `${leg.fromName} → ${leg.toName}`, detail: [legText(leg, mode)], link: { href, label: "Open leg" } };
}

/** The label a screen reader gives a marker: "Stop 2 of 7: Oxford, 3 nights", "Antwerp, start and end". */
export function markerLabel(marker: { kind: string; name: string; number: number | null }, count: number, extra?: string): string {
  if (marker.kind === "origin") return `${marker.name}, start and end of the route`;
  if (marker.number !== null) return `Stop ${marker.number} of ${count}: ${marker.name}${extra ? `, ${extra}` : ""}`;
  return marker.name;
}

/**
 * The itinerary's map with its popups: each stop says its nights and dates
 * and links to its page, each leg says from → to with its travel time and
 * links to the leg's page. `legHref` gives no link for a leg the server does
 * not have (yet).
 */
export function withPopups(
  shape: RouteShape,
  itinerary: Pick<ItineraryView, "stops" | "summary">,
  options: { mode: TransportMode; stopHref: (stopId: string) => string; legHref: (legIndex: number) => string },
): RouteShape {
  const stops = new Map(itinerary.stops.map((s) => [s.id, s]));
  const legs = new Map(itinerary.summary.legs.map((l) => [l.index, l]));
  return {
    ...shape,
    markers: shape.markers.map((m) => {
      if (m.key === ORIGIN_KEY && m.kind === "origin") return { ...m, popup: originPopup(m.name) };
      const stop = stops.get(m.key);
      return stop && m.number !== null ? { ...m, popup: stopPopup(stop, m.number, options.stopHref(stop.id)) } : m;
    }),
    lines: shape.lines.map((l) => {
      const leg = legs.get(l.legIndex);
      return leg ? { ...l, popup: legPopup(leg, options.mode, options.legHref(leg.index)) } : l;
    }),
  };
}

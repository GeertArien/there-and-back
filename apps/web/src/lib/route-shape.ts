// What a route map draws, worked out without Leaflet so it can be tested:
// the origin and the stops as markers, and one line per leg (origin → stops
// → origin), from the leg's geometry or, without one, a straight dashed line.
import { decodePolyline } from "@/lib/polyline";
import type { ItineraryView, Leg } from "@/lib/types";

export type LatLng = [number, number];

/** What a marker or a line says when it is clicked (lib/map-popups.ts). */
export interface MapPopup {
  title: string;
  detail: string[];
  link?: { href: string; label: string };
  /** A small picture above the title (a stop's cover); its tooltip says who made it. */
  image?: { src: string; credit: string };
}

export interface RouteMarker {
  /** A stop of the route, its origin, or a place of the trip (the Places map). */
  kind: "origin" | "stop" | "place";
  /** Names the marker for highlighting and linking with a list: the stop's or place's id, "origin" for the origin. */
  key: string;
  name: string;
  at: LatLng;
  /** The stop's number in route order (1 is the first stop); null for the origin and places. */
  number: number | null;
  /** Shown when the marker is clicked. */
  popup?: MapPopup;
  /** Where a click on the marker leads, for markers without a popup (the Places map). */
  href?: string;
}

export interface RouteLine {
  points: LatLng[];
  /** No geometry for this leg: a straight line between its ends, drawn dashed. */
  straight: boolean;
  /** The leg's index in the itinerary's summary. */
  legIndex: number;
  /**
   * Whether the leg includes a ferry or car shuttle train. The routing
   * service says how long a crossing is, not where on the leg it lies, so a
   * map can only mark the whole leg as one that includes a crossing.
   */
  crossing: "yes" | "no" | "unknown";
  popup?: MapPopup;
}

export interface RouteShape {
  markers: RouteMarker[];
  lines: RouteLine[];
  /** South-west and north-east corners of everything drawn; null when nothing is. */
  bounds: [LatLng, LatLng] | null;
}

export interface OriginPoint {
  name: string;
  lat: number | null;
  lon: number | null;
}

/** The marker key of the trip's origin. */
export const ORIGIN_KEY = "origin";

export function crossingState(leg: Pick<Leg, "crossings">): RouteLine["crossing"] {
  if (leg.crossings === null) return "unknown";
  return leg.crossings.length > 0 ? "yes" : "no";
}

/** The corners of a set of points; null when there are none. */
export function boundsOf(points: LatLng[]): [LatLng, LatLng] | null {
  if (points.length === 0) return null;
  let [south, west] = points[0]!;
  let [north, east] = points[0]!;
  for (const [lat, lon] of points) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return [
    [south, west],
    [north, east],
  ];
}

export function routeShape(
  itinerary: Pick<ItineraryView, "stops" | "summary">,
  origin: OriginPoint | null,
): RouteShape {
  const home: LatLng | null =
    origin && origin.lat !== null && origin.lon !== null ? [origin.lat, origin.lon] : null;
  const stopAt = new Map(itinerary.stops.map((s) => [s.id, [s.lat, s.lon] as LatLng]));
  const at = (stopId: string | null): LatLng | null => (stopId === null ? home : (stopAt.get(stopId) ?? null));

  const markers: RouteMarker[] = itinerary.stops.map((s, i) => ({
    kind: "stop",
    key: s.id,
    name: s.placeName,
    at: [s.lat, s.lon],
    number: i + 1,
  }));
  if (home && origin) markers.unshift({ kind: "origin", key: ORIGIN_KEY, name: origin.name, at: home, number: null });

  const lines: RouteLine[] = [];
  for (const leg of itinerary.summary.legs) {
    const decoded = leg.geometry ? decodePolyline(leg.geometry) : [];
    const common = { legIndex: leg.index, crossing: crossingState(leg) };
    if (decoded.length >= 2) {
      lines.push({ points: decoded, straight: false, ...common });
      continue;
    }
    const from = at(leg.fromStopId);
    const to = at(leg.toStopId);
    if (from && to) lines.push({ points: [from, to], straight: true, ...common });
  }

  return { markers, lines, bounds: boundsOf([...markers.map((m) => m.at), ...lines.flatMap((l) => l.points)]) };
}

/**
 * One leg on its own: its two ends as markers (the origin hollow) and its
 * line; null when there is no such leg. The stops keep their numbers in the
 * whole route, so "3" on the leg's map is the same stop as on the itinerary's.
 */
export function legShape(
  itinerary: Pick<ItineraryView, "stops" | "summary">,
  origin: OriginPoint | null,
  legIndex: number,
): RouteShape | null {
  const leg = itinerary.summary.legs[legIndex];
  if (!leg) return null;
  const ends = new Set([leg.fromStopId, leg.toStopId]);
  const shape = routeShape(
    { stops: itinerary.stops.filter((s) => ends.has(s.id)), summary: { ...itinerary.summary, legs: [leg] } },
    ends.has(null) ? origin : null,
  );
  const numberOf = new Map(itinerary.stops.map((s, i) => [s.id, i + 1]));
  return {
    ...shape,
    markers: shape.markers.map((m) => (m.kind === "stop" ? { ...m, number: numberOf.get(m.key) ?? m.number } : m)),
  };
}

/** The trip's places as dots, each leading to its page (the Places map). */
export function placesShape(
  places: ReadonlyArray<{ id: string; name: string; lat: number; lon: number }>,
  href: (placeId: string) => string,
): RouteShape {
  const markers: RouteMarker[] = places.map((p) => ({
    kind: "place",
    key: p.id,
    name: p.name,
    at: [p.lat, p.lon],
    number: null,
    href: href(p.id),
  }));
  return { markers, lines: [], bounds: boundsOf(markers.map((m) => m.at)) };
}

/** A map of one point: a place, or a stop's place. */
export function pointShape(key: string, name: string, lat: number, lon: number): RouteShape {
  const at: LatLng = [lat, lon];
  return { markers: [{ kind: "place", key, name, at, number: null }], lines: [], bounds: [at, at] };
}

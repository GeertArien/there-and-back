// What a route map draws, worked out without Leaflet so it can be tested:
// the origin and the stops as markers, and one line per leg (origin → stops
// → origin), from the leg's geometry or, without one, a straight dashed line.
import { decodePolyline } from "@/lib/polyline";
import type { ItineraryView } from "@/lib/types";

export type LatLng = [number, number];

export interface RouteMarker {
  kind: "origin" | "stop";
  name: string;
  at: LatLng;
}

export interface RouteLine {
  points: LatLng[];
  /** No geometry for this leg: a straight line between its ends, drawn dashed. */
  straight: boolean;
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

export function routeShape(
  itinerary: Pick<ItineraryView, "stops" | "summary">,
  origin: OriginPoint | null,
): RouteShape {
  const home: LatLng | null =
    origin && origin.lat !== null && origin.lon !== null ? [origin.lat, origin.lon] : null;
  const stopAt = new Map(itinerary.stops.map((s) => [s.id, [s.lat, s.lon] as LatLng]));
  const at = (stopId: string | null): LatLng | null => (stopId === null ? home : (stopAt.get(stopId) ?? null));

  const markers: RouteMarker[] = itinerary.stops.map((s) => ({ kind: "stop", name: s.placeName, at: [s.lat, s.lon] }));
  if (home && origin) markers.unshift({ kind: "origin", name: origin.name, at: home });

  const lines: RouteLine[] = [];
  for (const leg of itinerary.summary.legs) {
    const decoded = leg.geometry ? decodePolyline(leg.geometry) : [];
    if (decoded.length >= 2) {
      lines.push({ points: decoded, straight: false });
      continue;
    }
    const from = at(leg.fromStopId);
    const to = at(leg.toStopId);
    if (from && to) lines.push({ points: [from, to], straight: true });
  }

  const all = [...markers.map((m) => m.at), ...lines.flatMap((l) => l.points)];
  if (all.length === 0) return { markers, lines, bounds: null };
  let [south, west] = all[0]!;
  let [north, east] = all[0]!;
  for (const [lat, lon] of all) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return { markers, lines, bounds: [[south, west], [north, east]] };
}

/** One leg on its own: its two ends as markers (the origin hollow) and its line; null when there is no such leg. */
export function legShape(
  itinerary: Pick<ItineraryView, "stops" | "summary">,
  origin: OriginPoint | null,
  legIndex: number,
): RouteShape | null {
  const leg = itinerary.summary.legs[legIndex];
  if (!leg) return null;
  const ends = new Set([leg.fromStopId, leg.toStopId]);
  return routeShape(
    { stops: itinerary.stops.filter((s) => ends.has(s.id)), summary: { ...itinerary.summary, legs: [leg] } },
    ends.has(null) ? origin : null,
  );
}

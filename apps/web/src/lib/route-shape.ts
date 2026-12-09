// What a route map draws, worked out without Leaflet so it can be tested:
// the origin and the stops as markers, and one line per leg (origin → stops
// → origin), from the leg's geometry or, without one, a straight dashed line.
import { decodePolyline } from "@/lib/polyline";
import type { ConnectionMode, ItineraryView, Leg } from "@/lib/types";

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
  /** A stop of the route, its origin, an end of a chosen connection, or a place of the trip (the Places map). */
  kind: "origin" | "stop" | "port" | "place";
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
  /**
   * A chosen connection (decision 58): drawn as a line of its own between
   * its two ends, not along any route. Left out for a road leg.
   */
  kind?: "connection";
  /** The connection's mode, for its look (a flight arcs). */
  mode?: ConnectionMode;
  /** Names the line for highlighting with its row: the connection's id. */
  key?: string;
}

/** The marker key of one end of a connection: "<connection id>:from" or ":to". */
export const portKey = (connectionId: string, end: "from" | "to") => `${connectionId}:${end}`;

/**
 * A flight drawn as a gentle arc between its two ends, so it reads as flown
 * and not driven; points along a quadratic curve bent a little to one side.
 */
export function arcPoints(from: LatLng, to: LatLng, steps = 16): LatLng[] {
  const [lat1, lon1] = from;
  const [lat2, lon2] = to;
  const bend = 0.15;
  const control: LatLng = [(lat1 + lat2) / 2 - (lon2 - lon1) * bend, (lon1 + lon2) / 2 + (lat2 - lat1) * bend];
  const out: LatLng[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = (1 - t) * (1 - t);
    const b = 2 * (1 - t) * t;
    const c = t * t;
    out.push([a * lat1 + b * control[0] + c * lat2, a * lon1 + b * control[1] + c * lon2]);
  }
  return out;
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

/** What drawing a route needs of an itinerary; connections are left out by small test shapes. */
type Drawable = Pick<ItineraryView, "stops" | "summary"> & { connections?: ItineraryView["connections"] };

const samePlace = (a: LatLng, b: LatLng) => a[0] === b[0] && a[1] === b[1];

/** Where each end of a leg is on the map; null where it cannot be placed (no origin). */
function legEnds(itinerary: Drawable, home: LatLng | null, leg: Leg): { from: LatLng | null; to: LatLng | null } {
  const stopAt = new Map(itinerary.stops.map((s) => [s.id, [s.lat, s.lon] as LatLng]));
  const connection = new Map((itinerary.connections ?? []).map((c) => [c.id, c]));
  // A connection's own leg goes from its departure to its arrival; a road leg
  // next to one starts at its arrival or ends at its departure.
  const end = (side: "from" | "to"): LatLng | null => {
    const cId = side === "from" ? leg.fromConnectionId : leg.toConnectionId;
    const c = cId ? connection.get(cId) : undefined;
    if (c) {
      const which = leg.type === "connection" ? side : side === "from" ? "to" : "from";
      return which === "from" ? [c.fromLat, c.fromLon] : [c.toLat, c.toLon];
    }
    const stopId = side === "from" ? leg.fromStopId : leg.toStopId;
    return stopId === null ? home : (stopAt.get(stopId) ?? null);
  };
  return { from: end("from"), to: end("to") };
}

export function routeShape(itinerary: Drawable, origin: OriginPoint | null): RouteShape {
  const home: LatLng | null =
    origin && origin.lat !== null && origin.lon !== null ? [origin.lat, origin.lon] : null;

  const markers: RouteMarker[] = itinerary.stops.map((s, i) => ({
    kind: "stop",
    key: s.id,
    name: s.placeName,
    at: [s.lat, s.lon],
    number: i + 1,
  }));
  if (home && origin) markers.unshift({ kind: "origin", key: ORIGIN_KEY, name: origin.name, at: home, number: null });
  // The ends of chosen connections: small markers of their own, never numbered.
  // A stop at the terminal, the origin or an earlier end at the same spot is
  // marked already, so no second marker sits on it.
  for (const c of itinerary.connections ?? []) {
    for (const [end, name, at] of [
      ["from", c.fromName, [c.fromLat, c.fromLon]],
      ["to", c.toName, [c.toLat, c.toLon]],
    ] as const) {
      const point: LatLng = [at[0], at[1]];
      if (markers.some((m) => samePlace(m.at, point))) continue;
      markers.push({ kind: "port", key: portKey(c.id, end), name, at: point, number: null });
    }
  }
  const connectionOf = new Map((itinerary.connections ?? []).map((c) => [c.id, c]));

  const lines: RouteLine[] = [];
  for (const leg of itinerary.summary.legs) {
    if (leg.type === "connection" && leg.connection) {
      const { from, to } = legEnds(itinerary, home, leg);
      if (!from || !to) continue;
      const mode = leg.connection.mode ?? connectionOf.get(leg.connection.connectionId)?.mode;
      lines.push({
        points: mode === "flight" ? arcPoints(from, to) : [from, to],
        straight: true,
        legIndex: leg.index,
        crossing: "no",
        kind: "connection",
        mode,
        key: leg.connection.connectionId,
      });
      continue;
    }
    const decoded = leg.geometry ? decodePolyline(leg.geometry) : [];
    const common = { legIndex: leg.index, crossing: crossingState(leg) };
    if (decoded.length >= 2) {
      lines.push({ points: decoded, straight: false, ...common });
      continue;
    }
    const { from, to } = legEnds(itinerary, home, leg);
    if (from && to) lines.push({ points: [from, to], straight: true, ...common });
  }

  return { markers, lines, bounds: boundsOf([...markers.map((m) => m.at), ...lines.flatMap((l) => l.points)]) };
}

/**
 * One leg on its own: its two ends as markers (the origin hollow, a port as
 * a port) and its line; null when there is no such leg. The stops keep their
 * numbers in the whole route, so "3" on the leg's map is the same stop as on
 * the itinerary's.
 */
export function legShape(itinerary: Drawable, origin: OriginPoint | null, legIndex: number): RouteShape | null {
  const leg = itinerary.summary.legs[legIndex];
  if (!leg) return null;
  const whole = routeShape(itinerary, origin);
  const home: LatLng | null = origin && origin.lat !== null && origin.lon !== null ? [origin.lat, origin.lon] : null;
  const { from, to } = legEnds(itinerary, home, leg);
  // The marker drawn at each end: the first at that spot, as the whole route has it.
  const at = (point: LatLng | null) => (point ? whole.markers.find((m) => samePlace(m.at, point)) : undefined);
  const markers = [at(from), at(to)].filter((m): m is RouteMarker => m !== undefined);
  const unique = markers.filter((m, i) => markers.indexOf(m) === i);
  // The origin first, as it always was drawn.
  unique.sort((a, b) => (a.kind === "origin" ? -1 : b.kind === "origin" ? 1 : 0));
  const lines = whole.lines.filter((l) => l.legIndex === legIndex);
  return { markers: unique, lines, bounds: boundsOf([...unique.map((m) => m.at), ...lines.flatMap((l) => l.points)]) };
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

// An itinerary is one sequence of stops and chosen connections (decision
// 58). The pages show it in route order, with the legs between the items,
// and they may show a local order while a move is on its way. This works out,
// without React, which legs go where in an order: the same rule as the
// server's, so the local order looks like what the server will answer.
//
// The route is the origin, the items in order, and the origin again. A stop
// is one point; a connection is a road leg to its departure point, its own
// leg, and on from its arrival point. A road leg is left out when it would
// go from a point to the same point next to a connection (a stop at the
// terminal itself, two connections through one port); legs between two
// stops are never left out, as before connections.
import { stayDates } from "@/lib/reorder";
import type { OriginPoint } from "@/lib/route-shape";
import type { ConnectionView, ItineraryView, Leg, StopView } from "@/lib/types";

/** One item of the sequence, with what it stands for. */
export type RouteItem = { type: "stop"; id: string; stop: StopView } | { type: "connection"; id: string; connection: ConnectionView };

/** The items in the server's route order. */
export function itemsOf(itinerary: Pick<ItineraryView, "stops" | "items"> & { connections?: ConnectionView[] }): RouteItem[] {
  const stops = new Map(itinerary.stops.map((s) => [s.id, s]));
  const connections = new Map((itinerary.connections ?? []).map((c) => [c.id, c]));
  // Older answers (and small test shapes) may have no items: then it is the stops alone.
  const order = itinerary.items ?? itinerary.stops.map((s) => ({ type: "stop" as const, id: s.id, position: s.position }));
  const out: RouteItem[] = [];
  for (const item of order) {
    if (item.type === "stop") {
      const stop = stops.get(item.id);
      if (stop) out.push({ type: "stop", id: stop.id, stop });
    } else {
      const connection = connections.get(item.id);
      if (connection) out.push({ type: "connection", id: connection.id, connection });
    }
  }
  return out;
}

/** Items by id, to show a local order. */
export const itemsById = (items: RouteItem[]) => new Map(items.map((i) => [i.id, i] as const));

/** A point of the route: the origin, a stop, or one end of a connection. */
interface Point {
  placeId: string | null;
  lat: number | null;
  lon: number | null;
  name: string;
  stopId: string | null;
  connectionId: string | null;
}

/** A leg as the order on screen has it, with the server's figures when they are known. */
export interface LegSlot {
  type: "road" | "connection";
  fromName: string;
  toName: string;
  /** The ends' places: null is the origin. */
  fromPlaceId: string | null;
  toPlaceId: string | null;
  connectionId: string | null;
  /** The server's leg with these ends; undefined while the server has not routed the pair (a move on its way). */
  leg: Leg | undefined;
  /** Its index in the server's summary, only when the order shown is the server's: then it has a page. */
  index: number | null;
}

/** What the list shows with each item: the road leg arriving at it, and for a connection its own leg. */
export interface RouteRow {
  item: RouteItem;
  /** The road leg arriving at the stop or at the connection's departure point; null when there is none. */
  arriving: LegSlot | null;
  /** A connection's own leg. */
  own: LegSlot | null;
}

const samePoint = (a: Point, b: Point) =>
  (a.placeId !== null && a.placeId === b.placeId) || (a.lat !== null && a.lat === b.lat && a.lon !== null && a.lon === b.lon);

/**
 * The legs of an order of items, as the server builds them: `rows` (one per
 * item) and the leg home. With `server` (the legs of exactly this order, as
 * the server answered them) each slot carries the server's leg and index;
 * otherwise each road leg is looked up by its two places in every itinerary
 * of the trip (`legSources`), since a pair is often routed already elsewhere,
 * and a connection's own leg by its id.
 */
export function routeRows(
  items: RouteItem[],
  origin: OriginPoint | null,
  options: { server?: readonly Leg[]; legSources?: ReadonlyArray<Pick<ItineraryView, "summary">> } = {},
): { rows: RouteRow[]; home: LegSlot | null } {
  const home: Point | null =
    origin && origin.lat !== null && origin.lon !== null
      ? { placeId: null, lat: origin.lat, lon: origin.lon, name: origin.name, stopId: null, connectionId: null }
      : null;
  const slots: LegSlot[] = [];
  const road = (from: Point, to: Point): LegSlot | null => {
    if ((from.connectionId !== null || to.connectionId !== null) && samePoint(from, to)) return null;
    const slot: LegSlot = {
      type: "road",
      fromName: from.name,
      toName: to.name,
      fromPlaceId: from.placeId,
      toPlaceId: to.placeId,
      connectionId: null,
      leg: undefined,
      index: null,
    };
    slots.push(slot);
    return slot;
  };

  const rows: RouteRow[] = [];
  let cursor: Point | null = home;
  for (const item of items) {
    if (item.type === "stop") {
      const s = item.stop;
      const point: Point = { placeId: s.placeId, lat: s.lat, lon: s.lon, name: s.placeName, stopId: s.id, connectionId: null };
      rows.push({ item, arriving: cursor ? road(cursor, point) : null, own: null });
      cursor = point;
    } else {
      const c = item.connection;
      const from: Point = { placeId: c.fromPlaceId, lat: c.fromLat, lon: c.fromLon, name: c.fromName, stopId: null, connectionId: c.id };
      const to: Point = { placeId: c.toPlaceId, lat: c.toLat, lon: c.toLon, name: c.toName, stopId: null, connectionId: c.id };
      const arriving = cursor ? road(cursor, from) : null;
      const own: LegSlot = {
        type: "connection",
        fromName: c.fromName,
        toName: c.toName,
        fromPlaceId: c.fromPlaceId,
        toPlaceId: c.toPlaceId,
        connectionId: c.id,
        leg: undefined,
        index: null,
      };
      slots.push(own);
      rows.push({ item, arriving, own });
      cursor = to;
    }
  }
  const homeSlot = home && cursor && cursor !== home ? road(cursor, home) : null;

  const server = options.server;
  const matches =
    server !== undefined &&
    server.length === slots.length &&
    slots.every((slot, i) => server[i]!.type === slot.type && (slot.type === "road" || server[i]!.connection?.connectionId === slot.connectionId));
  if (matches) {
    slots.forEach((slot, i) => {
      slot.leg = server[i];
      slot.index = server[i]!.index;
    });
  } else {
    const sources = options.legSources ?? [];
    for (const slot of slots) slot.leg = findLeg(sources, slot);
  }
  return { rows, home: homeSlot };
}

function findLeg(sources: ReadonlyArray<Pick<ItineraryView, "summary">>, slot: LegSlot): Leg | undefined {
  for (const it of sources) {
    const leg = it.summary.legs.find((l) =>
      slot.type === "connection"
        ? l.type === "connection" && l.connection?.connectionId === slot.connectionId
        : l.type === "road" && l.fromPlaceId === slot.fromPlaceId && l.toPlaceId === slot.toPlaceId,
    );
    if (leg) return leg;
  }
  return undefined;
}

/**
 * Dates per item from the trip's start date and the nights shown, so they
 * follow a stepper tap or a dropped item at once; the server's dates follow
 * the same rule. A stop is arrived at and left; a connection departs on the
 * day it is reached and arrives its nights on board later.
 */
export function itemDates(
  startDate: string | null,
  items: RouteItem[],
  nightsOf: (stop: StopView) => number,
): Array<{ arrival: string; departure: string } | null> {
  return stayDates(
    startDate,
    items.map((item) => (item.type === "stop" ? nightsOf(item.stop) : item.connection.nightsOnBoard)),
  );
}

// The order logic of an itinerary's page, without React or dnd-kit, so it
// can be tested. The page shows the stops as a list of stop ids. While a stop
// is dragged, and while a move is on its way to the server, the screen shows
// a local order; the server's answer (and the refetch after it) is the truth
// again as soon as it arrives.
import type { ItineraryView, Leg, StopView } from "@/lib/types";

/** Stop ids in route order. */
export type Order = string[];

/** A move as `move_stop` takes it within one itinerary. */
export interface StopMove {
  stopId: string;
  /** 0-based index after the move. */
  position: number;
}

export const orderOf = (itinerary: Pick<ItineraryView, "stops">): Order => itinerary.stops.map((s) => s.id);

/** The order after a move, for showing it before the server answers. A position past the end is the end. */
export function applyMove(order: Order, move: StopMove): Order {
  if (!order.includes(move.stopId)) return order;
  const rest = order.filter((id) => id !== move.stopId);
  const at = Math.max(0, Math.min(move.position, rest.length));
  return [...rest.slice(0, at), move.stopId, ...rest.slice(at)];
}

/**
 * What a drop means for the server: the dragged stop takes the slot of the
 * one it was let go over. Null when it ends where it began (or over nothing).
 */
export function dropMove(order: Order, activeId: string, overId: string | null): StopMove | null {
  if (overId === null) return null;
  const from = order.indexOf(activeId);
  const to = order.indexOf(overId);
  if (from === -1 || to === -1 || from === to) return null;
  return { stopId: activeId, position: to };
}

/** One place up or down, if there is room. */
export function stepMove(order: Order, stopId: string, delta: -1 | 1): StopMove | null {
  const index = order.indexOf(stopId);
  const position = index + delta;
  if (index === -1 || position < 0 || position >= order.length) return null;
  return { stopId, position };
}

/**
 * The local order laid over what the server has now. Stops someone else
 * removed meanwhile drop out; stops someone else added show at the end.
 */
export function overlay(server: Order, local: Order): Order {
  const known = new Set(server);
  const kept = local.filter((id) => known.has(id));
  const placed = new Set(kept);
  return [...kept, ...server.filter((id) => !placed.has(id))];
}

/**
 * The order to show: the drag's while a stop is held (so a live refetch
 * cannot pull the list away from under the finger), else the last move's
 * laid over the server's while moves are on their way, else the server's.
 * A failed move clears `pending`, which is the rollback.
 */
export function shownOrder(server: Order, pending: Order | null, drag: Order | null): Order {
  if (drag) return drag;
  return pending ? overlay(server, pending) : server;
}

export const sameOrder = (a: Order, b: Order) => a.length === b.length && a.every((id, i) => b[i] === id);

/**
 * The server's leg between two consecutive points (a stop id, or null for
 * the origin), looked up in every itinerary of the trip: after a local move
 * the pair often exists already in another one. Undefined when the server
 * has not routed this pair yet; the screen then shows a quiet placeholder.
 */
export function legBetween(
  itineraries: Pick<ItineraryView, "summary">[],
  fromStopId: string | null,
  toStopId: string | null,
): Leg | undefined {
  for (const it of itineraries) {
    const leg = it.summary.legs.find((l) => l.fromStopId === fromStopId && l.toStopId === toStopId);
    if (leg) return leg;
  }
  return undefined;
}

/** Arrival and departure per stop from the start date and the nights shown, so dates follow a change at once. */
export function stayDates(startDate: string | null, nights: number[]): Array<{ arrival: string; departure: string } | null> {
  const start = startDate ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate) : null;
  if (!start) return nights.map(() => null);
  let day = Date.UTC(Number(start[1]), Number(start[2]) - 1, Number(start[3]));
  const plain = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return nights.map((n) => {
    const arrival = day;
    day += n * 86_400_000;
    return { arrival: plain(arrival), departure: plain(day) };
  });
}

/** Stops by id, to show a local order. */
export const stopsById = (stops: StopView[]) => new Map(stops.map((s) => [s.id, s] as const));

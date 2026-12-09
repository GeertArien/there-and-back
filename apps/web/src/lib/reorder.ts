// The order logic of an itinerary's page, without React or dnd-kit, so it
// can be tested. The page shows the itinerary's items (stops and chosen
// connections, decision 59) as one list of ids. While an item is dragged,
// and while a move is on its way to the server, the screen shows a local
// order; the server's answer (and the refetch after it) is the truth again
// as soon as it arrives.
//
// A position is the 0-based index in that one list, stops and connections
// counted together: what `move_stop` and `move_connection` take. The server
// takes the item out and puts it back at that index, which is exactly what
// `applyMove` does here, so the order shown is the order it will answer.
import type { ItineraryView } from "@/lib/types";

/** Item ids (stops and connections) in route order. */
export type Order = string[];

/** A move as `move_stop` and `move_connection` take it within one itinerary. */
export interface ItemMove {
  /** The stop's or connection's id. */
  id: string;
  /** 0-based index after the move, stops and connections counted together. */
  position: number;
}

/** The ids in route order: the server's items, or the stops alone in an answer without items. */
export const orderOf = (itinerary: Pick<ItineraryView, "stops"> & { items?: ItineraryView["items"] }): Order =>
  itinerary.items ? itinerary.items.map((i) => i.id) : itinerary.stops.map((s) => s.id);

/** The order after a move, for showing it before the server answers. A position past the end is the end. */
export function applyMove(order: Order, move: ItemMove): Order {
  if (!order.includes(move.id)) return order;
  const rest = order.filter((id) => id !== move.id);
  const at = Math.max(0, Math.min(move.position, rest.length));
  return [...rest.slice(0, at), move.id, ...rest.slice(at)];
}

/**
 * What a drop means for the server: the dragged item takes the slot of the
 * one it was let go over. Null when it ends where it began (or over nothing).
 */
export function dropMove(order: Order, activeId: string, overId: string | null): ItemMove | null {
  if (overId === null) return null;
  const from = order.indexOf(activeId);
  const to = order.indexOf(overId);
  if (from === -1 || to === -1 || from === to) return null;
  return { id: activeId, position: to };
}

/** One place up or down, past a stop or a connection alike, if there is room. */
export function stepMove(order: Order, id: string, delta: -1 | 1): ItemMove | null {
  const index = order.indexOf(id);
  const position = index + delta;
  if (index === -1 || position < 0 || position >= order.length) return null;
  return { id, position };
}

/**
 * A stop's number among the stops (1 is the first) in an order of items:
 * what "Moved York to stop 4." says, since a position also counts the
 * connections. Null for an id that is not a stop of the order.
 */
export function stopNumberIn(order: Order, stopIds: ReadonlySet<string>, id: string): number | null {
  if (!stopIds.has(id)) return null;
  const stops = order.filter((x) => stopIds.has(x));
  const n = stops.indexOf(id);
  return n === -1 ? null : n + 1;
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
 * Arrival and departure per item from the start date and the nights shown
 * (a connection's nights on board), so dates follow a change at once.
 */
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

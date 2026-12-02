// The order logic behind Mix, without React or dnd-kit, so it can be tested.
// Mix shows each itinerary's stops as a column of stop ids. While a stop is
// dragged, and while its move is on its way to the server, the screen shows
// a local order; the server's answer (and the refetch after it) is the truth
// again as soon as it arrives.
import type { ItineraryView, Leg, StopView } from "@/lib/types";

/** Stop ids per itinerary id, in route order. */
export type Columns = Record<string, string[]>;

/** A move as `move_stop` takes it, plus where the stop came from. */
export interface StopMove {
  stopId: string;
  fromItineraryId: string;
  toItineraryId: string;
  /** 0-based index in the target itinerary, after the move. */
  position: number;
}

/** Droppable ids of the columns themselves (for dropping into an empty one), kept apart from stop ids. */
const COLUMN_PREFIX = "column:";
export const columnDropId = (itineraryId: string) => `${COLUMN_PREFIX}${itineraryId}`;
export const columnOfDropId = (id: string): string | null =>
  id.startsWith(COLUMN_PREFIX) ? id.slice(COLUMN_PREFIX.length) : null;

export function columnsOf(itineraries: Pick<ItineraryView, "id" | "stops">[]): Columns {
  return Object.fromEntries(itineraries.map((it) => [it.id, it.stops.map((s) => s.id)]));
}

/** The itinerary a stop id (or a column's drop id) belongs to. */
export function columnOf(columns: Columns, id: string): string | null {
  const column = columnOfDropId(id);
  if (column !== null) return column in columns ? column : null;
  for (const [itineraryId, ids] of Object.entries(columns)) {
    if (ids.includes(id)) return itineraryId;
  }
  return null;
}

/**
 * While dragging over another column: the stop leaves its column and goes in
 * next to the stop it is over (after it when `below`), or at the end when it
 * is over the column itself. Returns the same object when nothing changes,
 * so a drag-over that repeats does not re-render.
 */
export function moveAcross(columns: Columns, activeId: string, overId: string, below: boolean): Columns {
  const from = columnOf(columns, activeId);
  const to = columnOf(columns, overId);
  if (!from || !to || from === to) return columns;
  const target = columns[to]!;
  const overIndex = target.indexOf(overId);
  const index = overIndex === -1 ? target.length : overIndex + (below ? 1 : 0);
  return {
    ...columns,
    [from]: columns[from]!.filter((id) => id !== activeId),
    [to]: [...target.slice(0, index), activeId, ...target.slice(index)],
  };
}

/** Within one column: the stop takes the place of the one it is over. */
export function moveWithin(columns: Columns, activeId: string, overId: string): Columns {
  const column = columnOf(columns, activeId);
  if (!column || columnOf(columns, overId) !== column) return columns;
  const ids = columns[column]!;
  const from = ids.indexOf(activeId);
  const to = columnOfDropId(overId) !== null ? ids.length - 1 : ids.indexOf(overId);
  if (from === -1 || to === -1 || from === to) return columns;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, activeId);
  return { ...columns, [column]: next };
}

/**
 * What a drop means for the server: where the stop is now compared with
 * where it was when the drag started. Null when it ended where it began.
 */
export function dropMove(before: Columns, after: Columns, stopId: string): StopMove | null {
  const from = columnOf(before, stopId);
  const to = columnOf(after, stopId);
  if (!from || !to) return null;
  const position = after[to]!.indexOf(stopId);
  if (from === to && before[from]!.indexOf(stopId) === position) return null;
  return { stopId, fromItineraryId: from, toItineraryId: to, position };
}

/** The order after a move, for showing it before the server answers. */
export function applyMove(columns: Columns, move: StopMove): Columns {
  if (!(move.toItineraryId in columns)) return columns;
  const next: Columns = {};
  for (const [id, ids] of Object.entries(columns)) next[id] = ids.filter((s) => s !== move.stopId);
  const target = next[move.toItineraryId]!;
  const at = Math.max(0, Math.min(move.position, target.length));
  next[move.toItineraryId] = [...target.slice(0, at), move.stopId, ...target.slice(at)];
  return next;
}

/**
 * The local order laid over what the server has now. Stops someone else
 * removed meanwhile drop out; stops someone else added show at the end of
 * their itinerary; itineraries that are gone are left out.
 */
export function overlay(server: Columns, local: Columns): Columns {
  const known = new Set(Object.values(server).flat());
  const placed = new Set<string>();
  const out: Columns = {};
  for (const itineraryId of Object.keys(server)) {
    const ids = (local[itineraryId] ?? []).filter((id) => known.has(id) && !placed.has(id));
    ids.forEach((id) => placed.add(id));
    out[itineraryId] = ids;
  }
  for (const [itineraryId, ids] of Object.entries(server)) {
    for (const id of ids) {
      if (!placed.has(id)) {
        out[itineraryId]!.push(id);
        placed.add(id);
      }
    }
  }
  return out;
}

/** Moving one place up or down within its itinerary, if there is room. */
export function stepMove(columns: Columns, stopId: string, delta: -1 | 1): StopMove | null {
  const column = columnOf(columns, stopId);
  if (!column) return null;
  const index = columns[column]!.indexOf(stopId);
  const position = index + delta;
  if (position < 0 || position >= columns[column]!.length) return null;
  return { stopId, fromItineraryId: column, toItineraryId: column, position };
}

/** Every stop of the trip by id, so a column can show stops that came from another one. */
export function stopsById(itineraries: Pick<ItineraryView, "stops">[]): Map<string, StopView> {
  return new Map(itineraries.flatMap((it) => it.stops.map((s) => [s.id, s] as const)));
}

/**
 * The server's leg between two consecutive points (a stop id, or null for
 * the origin), looked up in every itinerary: after a local move the pair
 * often exists already elsewhere. Undefined when the server has not routed
 * this pair yet; the screen then shows a quiet placeholder until it has.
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

// An itinerary is one sequence of items, each a stop or a chosen connection
// (decision 58). Both tables carry `position`, and together the positions
// are 0..n-1: the route is the origin, the items in position order, and the
// origin again. Every service that adds, moves or removes an item rebuilds
// the whole order here and writes it back with `placeItems`, inside the
// change's transaction, so the positions stay dense and a move is atomic.
import type { ItemRef } from "../repositories/types.js";
import { ToolError } from "../tools/types.js";

export interface Positioned {
  id: string;
  position: number;
}

/** The items in route order. Positions are dense in practice; a tie puts the stop first. */
export function sequenceOf(it: { stops: Positioned[]; connections: Positioned[] }): ItemRef[] {
  const items = [
    ...it.stops.map((s) => ({ type: "stop" as const, id: s.id, position: s.position })),
    ...it.connections.map((c) => ({ type: "connection" as const, id: c.id, position: c.position })),
  ];
  items.sort((a, b) => a.position - b.position || (a.type === b.type ? 0 : a.type === "stop" ? -1 : 1));
  return items.map(({ type, id }) => ({ type, id }));
}

export const without = (seq: ItemRef[], id: string) => seq.filter((i) => i.id !== id);

export function checkPosition(position: number, max: number, what: string): void {
  if (!Number.isInteger(position) || position < 0 || position > max) {
    throw new ToolError("invalid_input", `The position must be a whole number from 0 to ${max} ${what}.`);
  }
}

/**
 * Where an item goes in `seq` (which does not hold it): a 0-based position,
 * right after a stop, or right before one; at the end when none is given.
 */
export function insertionIndex(
  seq: ItemRef[],
  where: { position?: number | undefined; afterStopId?: string | undefined; beforeStopId?: string | undefined },
  itineraryName: string,
): number {
  const given = [where.position !== undefined, Boolean(where.afterStopId), Boolean(where.beforeStopId)].filter(Boolean).length;
  if (given > 1) {
    throw new ToolError("invalid_input", "Give at most one of position, afterStopId and beforeStopId.");
  }
  if (where.position !== undefined) {
    checkPosition(where.position, seq.length, "(0 is right after leaving the origin; the number of items appends it)");
    return where.position;
  }
  const stopId = where.afterStopId || where.beforeStopId;
  if (!stopId) return seq.length;
  const at = seq.findIndex((i) => i.type === "stop" && i.id === stopId);
  if (at < 0) {
    throw new ToolError(
      "invalid_input",
      `Stop "${stopId}" is not in "${itineraryName}"; use a stop id from that itinerary (get_itinerary).`,
      { stopId },
    );
  }
  return where.afterStopId ? at + 1 : at;
}

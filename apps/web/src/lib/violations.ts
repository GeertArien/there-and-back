// Violations as the people read them. The server's messages are written for
// an LLM ("set it with update_brief"), so the known codes get a plain
// sentence from their details here; an unknown code (a later view's
// validator) falls back to the server's message.
import { duration, nights } from "@/lib/format";
import { connectionModeLabel, crossingsInShort, legNumbers, travelWord, type TransportMode } from "@/lib/travel";
import type { ItineraryView, Leg, Violation } from "@/lib/types";

interface LegDetails {
  leg?: { index?: number; fromName?: string; toName?: string };
  actualMinutes?: number;
  allowedMinutes?: number;
  crossingMinutes?: number | null;
  crossingsKnown?: boolean;
  expected?: number;
  actual?: number;
  /** A travel day of several legs (decision 59). */
  legIndexes?: number[];
  nightsOnBoard?: number;
}

export interface ViolationContext {
  /** The itinerary's legs: a leg over the limit then names its crossings the way its own line does. */
  legs?: readonly Leg[];
  /** "riding" instead of "driving" on a bicycle trip. */
  mode?: TransportMode;
}

/** A violation as a sentence for people; the words for the road come from lib/travel.ts. */
export function violationText(v: Violation, context: ViolationContext = {}): string {
  const { legs, mode = "car" } = context;
  const d = (v.details ?? {}) as LegDetails;
  switch (v.code) {
    case "no_stops":
      return "No stops yet.";
    case "origin_missing":
      return "The brief has no starting point yet, so the drive out and back home is not counted.";
    case "total_nights_missing":
      return "The brief has no total number of nights yet, so the nights cannot be checked.";
    case "nights_total_mismatch":
      if (typeof d.expected === "number" && typeof d.actual === "number" && typeof d.nightsOnBoard === "number" && d.nightsOnBoard > 0) {
        // Nights on board count towards the trip's nights (decision 59).
        const diff = d.expected - d.actual;
        const what = `The stops and ${nights(d.nightsOnBoard)} on board add up to ${nights(d.actual)}`;
        return diff > 0
          ? `${what}, ${nights(diff)} short of the ${d.expected} in the brief.`
          : `${what}, ${nights(-diff)} more than the ${d.expected} in the brief.`;
      }
      if (typeof d.expected === "number" && typeof d.actual === "number") {
        const diff = d.expected - d.actual;
        return diff > 0
          ? `The stops add up to ${nights(d.actual)}, ${nights(diff)} short of the ${d.expected} in the brief.`
          : `The stops add up to ${nights(d.actual)}, ${nights(-diff)} more than the ${d.expected} in the brief.`;
      }
      return v.message;
    case "leg_too_long":
      if (
        Array.isArray(d.legIndexes) &&
        d.legIndexes.length > 1 &&
        d.leg?.fromName &&
        d.leg.toName &&
        typeof d.actualMinutes === "number" &&
        typeof d.allowedMinutes === "number"
      ) {
        // A travel day of several legs (decision 59): the drive to a port, a
        // daytime connection and the drive on, with no night in between.
        const word = travelWord(mode);
        const roads = legs ? d.legIndexes.filter((i) => legs[i]?.type !== "connection") : d.legIndexes;
        const between = legs
          ? d.legIndexes.flatMap((i) => (legs[i]?.type === "connection" && legs[i]?.connection ? [legs[i]!.connection!] : []))
          : [];
        const via =
          between.length > 0
            ? `, with ${between.map((c) => `${connectionModeLabel(c.mode).toLowerCase()} ${c.name}`).join(" and ")} in between`
            : "";
        const takes = d.crossingsKnown === false ? `${duration(d.actualMinutes)} door to door` : `${duration(d.actualMinutes)} ${word}`;
        return `${d.leg.fromName} to ${d.leg.toName} is one travel day (${legNumbers(roads)}${via}): ${takes} in all, longer than the ${duration(d.allowedMinutes)} limit on ${word}.`;
      }
      if (d.leg?.fromName && d.leg.toName && typeof d.actualMinutes === "number" && typeof d.allowedMinutes === "number") {
        // The limit is on driving (decision 47); a crossing is said apart,
        // as on the leg's own line.
        const crossings = typeof d.leg.index === "number" ? legs?.[d.leg.index]?.crossings : undefined;
        const extra =
          crossings && crossings.length > 0
            ? crossingsInShort(crossings)
            : typeof d.crossingMinutes === "number" && d.crossingMinutes > 0
              ? `crossings ${duration(d.crossingMinutes)}`
              : "";
        const word = travelWord(mode);
        const takes =
          d.crossingsKnown === false
            ? `${duration(d.actualMinutes)} door to door`
            : `${duration(d.actualMinutes)} ${word}${extra ? ` (+ ${extra})` : ""}`;
        return `${d.leg.fromName} to ${d.leg.toName} takes ${takes}, longer than the ${duration(d.allowedMinutes)} limit on ${word}.`;
      }
      return v.message;
    case "leg_unroutable":
      if (d.leg?.fromName && d.leg.toName) return `No route was found from ${d.leg.fromName} to ${d.leg.toName}.`;
      return v.message;
    case "routing_unavailable":
      return "Distances and driving times are unknown for now: the routing service could not be reached.";
    case "connection_duration_missing":
      // A warning, said calmly on the connection's own row: the figure is entered, never guessed.
      return "No duration yet: take it from the operator's timetable and add it with Edit.";
    default:
      return v.message;
  }
}

/**
 * Where each violation shows: with the stop it concerns (a leg's violation
 * goes with the stop the leg arrives at), with the drive home (a leg back to
 * the origin), or under the itinerary's totals.
 */
export function placeViolations(itinerary: Pick<ItineraryView, "stops" | "violations" | "summary"> & { connections?: ItineraryView["connections"] }): {
  byStop: Map<string, Violation[]>;
  /** With the chosen connection they concern (decision 59): its own warnings, and a leg to its departure point. */
  byConnection: Map<string, Violation[]>;
  home: Violation[];
  general: Violation[];
} {
  const stopIds = new Set(itinerary.stops.map((s) => s.id));
  const connectionIds = new Set((itinerary.connections ?? []).map((c) => c.id));
  const byStop = new Map<string, Violation[]>();
  const byConnection = new Map<string, Violation[]>();
  const home: Violation[] = [];
  const general: Violation[] = [];
  const add = (map: Map<string, Violation[]>, key: string, v: Violation) => map.set(key, [...(map.get(key) ?? []), v]);
  for (const v of itinerary.violations) {
    // A travel day of several legs is about where the day ends: its last leg.
    const dayLegs = (v.details as LegDetails | undefined)?.legIndexes;
    const legIndex = Array.isArray(dayLegs) && dayLegs.length > 0 ? dayLegs.at(-1) : v.legIndex;
    const leg = legIndex !== undefined ? itinerary.summary.legs[legIndex] : undefined;
    if (v.stopId && stopIds.has(v.stopId)) {
      add(byStop, v.stopId, v);
    } else if (v.connectionId && connectionIds.has(v.connectionId)) {
      add(byConnection, v.connectionId, v);
    } else if (leg && leg.toStopId === null && leg.toConnectionId && connectionIds.has(leg.toConnectionId)) {
      // The drive to a port (or the connection itself): with the connection's row.
      add(byConnection, leg.toConnectionId, v);
    } else if (leg && leg.toStopId === null) {
      home.push(v);
    } else {
      general.push(v);
    }
  }
  return { byStop, byConnection, home, general };
}

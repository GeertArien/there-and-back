// Violations as the people read them. The server's messages are written for
// an LLM ("set it with update_brief"), so the known codes get a plain
// sentence from their details here; an unknown code (a later view's
// validator) falls back to the server's message.
import { duration, nights } from "@/lib/format";
import { crossingsInShort, travelWord, type TransportMode } from "@/lib/travel";
import type { ItineraryView, Leg, Violation } from "@/lib/types";

interface LegDetails {
  leg?: { index?: number; fromName?: string; toName?: string };
  actualMinutes?: number;
  allowedMinutes?: number;
  crossingMinutes?: number | null;
  crossingsKnown?: boolean;
  expected?: number;
  actual?: number;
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
      if (typeof d.expected === "number" && typeof d.actual === "number") {
        const diff = d.expected - d.actual;
        return diff > 0
          ? `The stops add up to ${nights(d.actual)}, ${nights(diff)} short of the ${d.expected} in the brief.`
          : `The stops add up to ${nights(d.actual)}, ${nights(-diff)} more than the ${d.expected} in the brief.`;
      }
      return v.message;
    case "leg_too_long":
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
    default:
      return v.message;
  }
}

/**
 * Where each violation shows: with the stop it concerns (a leg's violation
 * goes with the stop the leg arrives at), with the drive home (a leg back to
 * the origin), or under the itinerary's totals.
 */
export function placeViolations(itinerary: Pick<ItineraryView, "stops" | "violations" | "summary">): {
  byStop: Map<string, Violation[]>;
  home: Violation[];
  general: Violation[];
} {
  const stopIds = new Set(itinerary.stops.map((s) => s.id));
  const byStop = new Map<string, Violation[]>();
  const home: Violation[] = [];
  const general: Violation[] = [];
  for (const v of itinerary.violations) {
    if (v.stopId && stopIds.has(v.stopId)) {
      byStop.set(v.stopId, [...(byStop.get(v.stopId) ?? []), v]);
    } else if (v.legIndex !== undefined && itinerary.summary.legs[v.legIndex]?.toStopId === null) {
      home.push(v);
    } else {
      general.push(v);
    }
  }
  return { byStop, home, general };
}

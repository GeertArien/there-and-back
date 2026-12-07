// How every screen says a distance or a time on the road (decisions 47 and
// 49), in one place so the screens cannot drift apart. The owner could not
// tell whether a "driving" total included the ferry, so:
//
// - "driving" ("riding" by bicycle) is always without crossings;
// - a crossing is a "ferry" or a "car shuttle train", always named on its
//   own, after the driving: "+ car shuttle train 35 min";
// - "door to door" is the whole leg or route, crossings included;
// - while the routing service could not say which part is a crossing, only
//   the door-to-door figure is shown, and nothing is called driving.
//
// A figure is never shown bare: it always comes with one of those words.
//
// Distances are whole kilometres. The server's parts add up to its totals in
// tenths of a km; rounded one by one they might not (237.4 + 58.4 = 295.8
// would show 237 + 58 = 296), so the parts of one figure are rounded
// together and always add up to the total shown.
import { distanceKm, duration } from "@/lib/format";
import type { ItineraryView, Leg } from "@/lib/types";

export type TransportMode = "car" | "bicycle";
export type Crossing = NonNullable<Leg["crossings"]>[number];
type Summary = ItineraryView["summary"];

/** "driving", or "riding" on a bicycle trip. */
export function travelWord(mode: TransportMode): "driving" | "riding" {
  return mode === "bicycle" ? "riding" : "driving";
}

/** A crossing's kind as a label: "Ferry", "Car shuttle train". */
export function crossingKind(kind: Crossing["kind"]): "Ferry" | "Car shuttle train" {
  return kind === "train" ? "Car shuttle train" : "Ferry";
}

/**
 * Whole kilometres for parts that together make a total, so the parts shown
 * add up to the total shown: each part rounded down, and the kilometres
 * still missing go to the parts with the largest remainders. On a tie the
 * later part takes it, so the driving (always first) keeps its own plain
 * rounding. Works in tenths, as the server reports them.
 */
export function wholeKmParts(parts: number[]): number[] {
  const tenths = parts.map((p) => Math.max(0, Math.round(p * 10)));
  const total = Math.floor((tenths.reduce((a, b) => a + b, 0) + 5) / 10);
  const whole = tenths.map((t) => Math.floor(t / 10));
  let missing = total - whole.reduce((a, b) => a + b, 0);
  const order = tenths.map((t, i) => ({ i, rest: t % 10 })).sort((a, b) => b.rest - a.rest || b.i - a.i);
  for (const { i } of order) {
    if (missing <= 0) break;
    whole[i] = whole[i]! + 1;
    missing -= 1;
  }
  return whole;
}

/** "237 km"; a short crossing that rounds to nothing is "under 1 km", not "0 km". */
function km(whole: number, raw: number): string {
  return whole === 0 && raw > 0 ? "under 1 km" : distanceKm(whole);
}

function minutes(m: number): string {
  return m === 0 ? "under 1 min" : duration(m);
}

/** One part of a leg or route, ready to show. */
export interface Figures {
  time: string;
  distance: string;
}

export interface CrossingPart extends Figures {
  /** "Ferry", "Car shuttle train". */
  label: string;
  /** "Le Shuttle", "Dartmouth Higher Ferry"; null when the map data has none. */
  name: string | null;
}

/**
 * One leg in parts: the driving once (the routing service gives it as one
 * figure, not split around a crossing), then each crossing in route order,
 * then the whole leg door to door.
 */
export type LegParts =
  | { state: "unrouted" }
  | { state: "unknown"; total: Figures }
  | { state: "split"; driving: Figures; crossings: CrossingPart[]; total: Figures };

export function legParts(leg: Leg): LegParts {
  if (leg.durationMinutes === null || leg.distanceKm === null) return { state: "unrouted" };
  const total = { time: duration(leg.durationMinutes), distance: distanceKm(leg.distanceKm) };
  if (leg.crossings === null || leg.drivingMinutes === null || leg.drivingDistanceKm === null) {
    return { state: "unknown", total };
  }
  const [driveKm, ...crossKm] = wholeKmParts([leg.drivingDistanceKm, ...leg.crossings.map((c) => c.distanceKm)]);
  return {
    state: "split",
    driving: { time: duration(leg.drivingMinutes), distance: km(driveKm!, leg.drivingDistanceKm) },
    crossings: leg.crossings.map((c, i) => ({
      label: crossingKind(c.kind),
      name: c.name,
      time: minutes(c.durationMinutes),
      distance: km(crossKm[i]!, c.distanceKm),
    })),
    total,
  };
}

/**
 * A leg's crossings in a few words, for a line with little room: "ferry 5
 * min", "car shuttle train 35 min", "2 ferries 25 min", "2 crossings 1 h
 * 10" (a ferry and a train). Empty when there are none.
 */
export function crossingsInShort(crossings: readonly Crossing[]): string {
  if (crossings.length === 0) return "";
  const time = minutes(crossings.reduce((sum, c) => sum + c.durationMinutes, 0));
  const kinds = new Set(crossings.map((c) => c.kind));
  if (crossings.length === 1) return `${crossingKind(crossings[0]!.kind).toLowerCase()} ${time}`;
  const what = kinds.size > 1 ? "crossings" : kinds.has("train") ? "car shuttle trains" : "ferries";
  return `${crossings.length} ${what} ${time}`;
}

/**
 * A leg on one quiet line: `main` is "2 h 58 driving · 237 km" (or "3 h 33
 * door to door · 296 km" while its crossings are unknown, "no route known"
 * without a route); `crossings`, when it has any, is "+ car shuttle train
 * 35 min", to show after it.
 */
export function legInShort(leg: Leg, mode: TransportMode): { main: string; crossings: string | null } {
  const parts = legParts(leg);
  if (parts.state === "unrouted") return { main: "no route known", crossings: null };
  if (parts.state === "unknown") return { main: `${parts.total.time} door to door · ${parts.total.distance}`, crossings: null };
  const extra = crossingsInShort(leg.crossings ?? []);
  return {
    main: `${parts.driving.time} ${travelWord(mode)} · ${parts.driving.distance}`,
    crossings: extra ? `+ ${extra}` : null,
  };
}

/** The same as one string: "2 h 58 driving · 237 km + car shuttle train 35 min". */
export function legText(leg: Leg, mode: TransportMode): string {
  const { main, crossings } = legInShort(leg, mode);
  return crossings ? `${main} ${crossings}` : main;
}

/** A row of a route's totals: "Driving" and "30 h 10 · 2,089 km". */
export interface TotalRow {
  label: string;
  figures: string;
  /** The door-to-door row under the split: there for the sum, said quietly. */
  quiet?: boolean;
}

/**
 * What a route adds up to, as rows: the driving, and only when there are
 * crossings, a row for them ("2 crossings") and one door to door. While
 * some leg's crossings are unknown: one "Door to door" row and a sentence
 * saying why. The longest leg is the longest drive (the server picks it by
 * driving time).
 */
export function routeTotals(summary: Summary, mode: TransportMode): { rows: TotalRow[]; note: string | null; longest: string | null } {
  const word = travelWord(mode);
  const longestLeg = summary.longestLeg ? summary.legs[summary.longestLeg.index] : undefined;
  const longest =
    longestLeg && summary.longestLeg
      ? summary.longestLeg.drivingMinutes !== null
        ? `Longest ${word === "riding" ? "ride" : "drive"}: ${longestLeg.fromName} to ${longestLeg.toName}, ${duration(summary.longestLeg.drivingMinutes)}`
        : `Longest leg: ${longestLeg.fromName} to ${longestLeg.toName}, ${duration(summary.longestLeg.durationMinutes)} door to door`
      : null;

  if (summary.totalDistanceKm === null || summary.totalDurationMinutes === null) return { rows: [], note: null, longest };
  const total = `${duration(summary.totalDurationMinutes)} · ${distanceKm(summary.totalDistanceKm)}`;
  if (
    summary.totalDrivingMinutes === null ||
    summary.totalDrivingDistanceKm === null ||
    summary.crossingsCount === null ||
    summary.totalCrossingMinutes === null ||
    summary.totalCrossingDistanceKm === null
  ) {
    return {
      rows: [{ label: "Door to door", figures: total }],
      note: "The routing service did not say which part is a ferry or car shuttle train.",
      longest,
    };
  }
  const [driveKm, crossKm] = wholeKmParts([summary.totalDrivingDistanceKm, summary.totalCrossingDistanceKm]);
  const driving: TotalRow = {
    label: word === "riding" ? "Riding" : "Driving",
    figures: `${duration(summary.totalDrivingMinutes)} · ${km(driveKm!, summary.totalDrivingDistanceKm)}`,
  };
  if (summary.crossingsCount === 0) return { rows: [driving], note: null, longest };
  return {
    rows: [
      driving,
      {
        label: summary.crossingsCount === 1 ? "1 crossing" : `${summary.crossingsCount} crossings`,
        figures: `${minutes(summary.totalCrossingMinutes)} · ${km(crossKm!, summary.totalCrossingDistanceKm)}`,
      },
      { label: "Door to door", figures: total, quiet: true },
    ],
    note: null,
    longest,
  };
}

/** No-break spaces inside a duration, so a sentence never wraps "3 h 08" into "3" and "h 08". */
function whole(text: string): string {
  return text.replace(/ /g, "\u00a0");
}

/**
 * A leg against the brief's limit on driving per leg (decision 47: the
 * limit is on driving; ferry and train time does not count). Null without a
 * route. While the crossings are unknown the whole leg is compared, as the
 * server does, and the sentence says so.
 */
export function legLimit(
  leg: Leg,
  maxHoursPerLeg: number | null,
  mode: TransportMode,
): { over: boolean; text: string } | null {
  const word = travelWord(mode);
  if (leg.durationMinutes === null) return null;
  if (maxHoursPerLeg === null) return { over: false, text: `The brief sets no limit on ${word} per leg.` };
  const limit = Math.round(maxHoursPerLeg * 60);
  const known = leg.crossings !== null && leg.drivingMinutes !== null;
  const compared = known ? leg.drivingMinutes! : leg.durationMinutes;
  const over = compared > limit;
  const verdict = over ? `over it by ${whole(duration(compared - limit))}` : "within it";
  if (!known) {
    return {
      over,
      text: `The limit is ${whole(duration(limit))} of ${word} per leg. Which part of this leg is a crossing is not known, so the whole ${whole(duration(compared))} counts: ${verdict}.`,
    };
  }
  const count = (leg.crossings ?? []).length;
  const crossings = count === 0 ? "" : count === 1 ? " The crossing does not count." : " The crossings do not count.";
  return {
    over,
    text: `The limit is ${whole(duration(limit))} of ${word} per leg; this leg's ${whole(duration(compared))} is ${verdict}.${crossings}`,
  };
}

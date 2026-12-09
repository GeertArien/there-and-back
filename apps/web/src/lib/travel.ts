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
// A chosen connection (decision 58: a ferry, car shuttle train, flight,
// train or coach the people picked) is neither driving nor a crossing. It is
// named by its mode ("Ferry", "Flight"), its duration is always said to be
// "as entered" (it comes from a timetable, not the routing service), its
// distance is "about … in a straight line", and its nights are "on board".
//
// Distances are whole kilometres. The server's parts add up to its totals in
// tenths of a km; rounded one by one they might not (237.4 + 58.4 = 295.8
// would show 237 + 58 = 296), so the parts of one figure are rounded
// together and always add up to the total shown.
import { distanceKm, duration, nights } from "@/lib/format";
import type { ConnectionMode, DrivingDay, ItineraryView, Leg } from "@/lib/types";

export type TransportMode = "car" | "bicycle";
export type Crossing = NonNullable<Leg["crossings"]>[number];
type Summary = ItineraryView["summary"];

// --- Chosen connections (decision 58) ---------------------------------------------

const MODE_LABELS: Record<ConnectionMode, string> = {
  ferry: "Ferry",
  // The same words as a crossing of that kind, so the Channel Tunnel reads the same either way.
  car_train: "Car shuttle train",
  flight: "Flight",
  train: "Train",
  coach: "Coach",
  other: "Connection",
};

/** The order the add sheet offers the modes in: the ones that take the car first. */
export const CONNECTION_MODE_ORDER: ConnectionMode[] = ["ferry", "car_train", "flight", "train", "coach", "other"];

/** "Ferry", "Car shuttle train", "Flight", "Train", "Coach"; "Connection" for anything else. */
export function connectionModeLabel(mode: ConnectionMode): string {
  return MODE_LABELS[mode] ?? "Connection";
}

const END_WORDS: Record<ConnectionMode, string> = {
  ferry: "Ferry port",
  car_train: "Car train terminal",
  flight: "Airport",
  train: "Station",
  coach: "Coach station",
  other: "Terminal",
};

/** What a connection's end is called: "Ferry port", "Airport", "Station". */
export function connectionEndWord(mode: ConnectionMode | undefined): string {
  return mode ? (END_WORDS[mode] ?? "Terminal") : "Port or station";
}

/**
 * "Ferry port for DFDS IJmuiden – Newcastle in “Scotland & the North”": a
 * place that is a connection's end, said quietly where its uses are listed.
 * Without the mode (the itineraries not loaded) it is a "Port or station".
 */
export function portUseText(use: { connectionName: string; itineraryName: string }, mode?: ConnectionMode): string {
  return `${connectionEndWord(mode)} for ${use.connectionName} in “${use.itineraryName}”`;
}

/**
 * A connection's duration, always marked as entered: it comes from the
 * operator's timetable, never from the routing service. "16 h 15, as
 * entered"; without one, that it is not known yet.
 */
export function enteredDuration(minutes: number | null): string {
  return minutes ? `${duration(minutes)}, as entered` : "duration not known yet";
}

/** "1 night on board", "2 nights on board"; empty for a daytime connection. */
export function nightsOnBoardText(n: number): string {
  return n > 0 ? `${nights(n)} on board` : "";
}

/** A connection's distance: the straight line between its ends, so always "about". */
export function straightLineKm(km: number): string {
  return `about ${distanceKm(km)} in a straight line`;
}

/** What a connection needs to be said in a few words. */
export interface ConnectionWords {
  mode: ConnectionMode;
  name: string;
  durationMinutes: number | null;
  nightsOnBoard: number;
}

/** "Ferry · 16 h 15, as entered · 1 night on board": a connection on one quiet line. */
export function connectionInShort(c: ConnectionWords): string {
  return [connectionModeLabel(c.mode), enteredDuration(c.durationMinutes), nightsOnBoardText(c.nightsOnBoard)].filter(Boolean).join(" · ");
}

/** `the ferry "DFDS IJmuiden – Newcastle"`: a connection named in a sentence (notices, dialogs). */
export function theConnection(c: { mode: ConnectionMode; name: string }): string {
  return `the ${connectionModeLabel(c.mode).toLowerCase()} "${c.name}"`;
}

/** "21 nights", or "21 nights, 2 of them on board" when some are spent on a ferry or sleeper. */
export function nightsWithBoard(total: number, onBoard: number): string {
  return onBoard > 0 ? `${nights(total)}, ${onBoard} of them on board` : nights(total);
}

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
  // A chosen connection is never driving: its mode and its entered time.
  if (leg.type === "connection" && leg.connection) {
    return {
      main: connectionInShort({
        mode: leg.connection.mode,
        name: leg.connection.name,
        durationMinutes: leg.durationMinutes,
        nightsOnBoard: leg.connection.nightsOnBoard,
      }),
      crossings: null,
    };
  }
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
 * The longest travel day (decision 58), the one the driving limit is about.
 * Without chosen connections every day is one leg, and it reads as it always
 * did: "Longest drive: Bath to Antwerp, 7 h". With them a day can span the
 * drive to a port, a daytime ferry and the drive on, so it is a "driving
 * day", with the number of legs when there are several.
 */
export function longestDriveText(summary: Pick<Summary, "longestDrive" | "connectionsCount">, mode: TransportMode): string | null {
  const day = summary.longestDrive;
  if (!day) return null;
  const word = travelWord(mode);
  const where = `${day.fromName} to ${day.toName}`;
  const legs = day.roadLegIndexes.length > 1 ? ` over ${day.roadLegIndexes.length} legs` : "";
  if (summary.connectionsCount === 0 && day.roadLegIndexes.length <= 1) {
    return day.drivingMinutes !== null
      ? `Longest ${word === "riding" ? "ride" : "drive"}: ${where}, ${duration(day.drivingMinutes)}`
      : `Longest leg: ${where}, ${duration(day.measuredMinutes)} door to door`;
  }
  const label = `Longest ${word} day`;
  return day.drivingMinutes !== null
    ? `${label}: ${where}, ${duration(day.drivingMinutes)}${legs}`
    : `${label}: ${where}, ${duration(day.measuredMinutes)} door to door${legs}`;
}

/**
 * What a route adds up to, as rows: the driving; only when there are
 * crossings, a row for them ("2 crossings"); only when there are chosen
 * connections, a row for them ("2 connections", entered time, approximate
 * distance); and door to door under any of those. While some leg's
 * crossings are unknown: no driving row, door to door and a sentence saying
 * why. The longest drive is the longest travel day (the server picks it by
 * driving time).
 */
export function routeTotals(summary: Summary, mode: TransportMode): { rows: TotalRow[]; note: string | null; longest: string | null } {
  const word = travelWord(mode);
  const longest = longestDriveText(summary, mode);
  const connections = summary.connectionsCount ?? 0;
  const totalKnown = summary.totalDistanceKm !== null && summary.totalDurationMinutes !== null;
  // A chosen connection's distance is a straight line, so a total that includes one is approximate.
  const about = summary.distanceApproximate ? "about " : "";
  const total = totalKnown ? `${duration(summary.totalDurationMinutes)} · ${about}${distanceKm(summary.totalDistanceKm)}` : null;
  const connectionRow = (connectionKm: number): TotalRow => ({
    label: connections === 1 ? "1 connection" : `${connections} connections`,
    // "As entered" is said on each connection's row; here it would push the label onto two lines on a phone.
    figures: `${summary.totalConnectionMinutes !== null ? duration(summary.totalConnectionMinutes) : "time not known"} · about ${distanceKm(connectionKm)}`,
  });
  const splitKnown =
    summary.totalDrivingMinutes !== null &&
    summary.totalDrivingDistanceKm !== null &&
    summary.crossingsCount !== null &&
    summary.totalCrossingMinutes !== null &&
    summary.totalCrossingDistanceKm !== null;

  if (!splitKnown) {
    // Without connections a route with an unknown leg has nothing to add up, as before.
    if (!total && connections === 0) return { rows: [], note: null, longest };
    const rows: TotalRow[] = [];
    if (connections > 0) rows.push(connectionRow(summary.totalConnectionDistanceKm));
    if (total) rows.push({ label: "Door to door", figures: total });
    return { rows, note: total ? "The routing service did not say which part is a ferry or car shuttle train." : null, longest };
  }
  if (!total && connections === 0) return { rows: [], note: null, longest };
  // The parts are rounded together so that they add up to the door-to-door distance.
  const [driveKm, crossKm, connectionKm] = wholeKmParts([
    summary.totalDrivingDistanceKm!,
    summary.totalCrossingDistanceKm!,
    ...(connections > 0 ? [summary.totalConnectionDistanceKm] : []),
  ]);
  const driving: TotalRow = {
    label: word === "riding" ? "Riding" : "Driving",
    figures: `${duration(summary.totalDrivingMinutes)} · ${km(driveKm!, summary.totalDrivingDistanceKm!)}`,
  };
  if (summary.crossingsCount === 0 && connections === 0) return { rows: [driving], note: null, longest };
  const rows: TotalRow[] = [driving];
  if (summary.crossingsCount! > 0) {
    rows.push({
      label: summary.crossingsCount === 1 ? "1 crossing" : `${summary.crossingsCount} crossings`,
      figures: `${minutes(summary.totalCrossingMinutes!)} · ${km(crossKm!, summary.totalCrossingDistanceKm!)}`,
    });
  }
  if (connections > 0) rows.push(connectionRow(connectionKm!));
  if (total) rows.push({ label: "Door to door", figures: total, quiet: true });
  return { rows, note: null, longest };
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
  /** The summary's travel days (decision 58): a leg that shares its day with others is measured with them. */
  days?: readonly DrivingDay[],
): { over: boolean; text: string } | null {
  const word = travelWord(mode);
  if (leg.type === "connection") {
    // Never driving; an overnight one ends the travel day before it.
    const overnight = (leg.connection?.nightsOnBoard ?? 0) > 0;
    return {
      over: false,
      text: overnight
        ? `A connection is not ${word}, so it does not count towards the limit; the night on board ends the travel day before it.`
        : `A connection is not ${word}, so it does not count towards the limit; the ${word} before and after it is one travel day.`,
    };
  }
  if (leg.durationMinutes === null) return null;
  const day = days?.find((d) => d.legIndexes.includes(leg.index));
  if (day && day.roadLegIndexes.length > 1) return dayLimit(day, maxHoursPerLeg, mode);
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

/** "legs 8 and 10", "legs 1, 2 and 3": 1-based, as the pages number them. */
export function legNumbers(indexes: readonly number[]): string {
  const n = indexes.map((i) => String(i + 1));
  if (n.length === 1) return `leg ${n[0]}`;
  return `legs ${n.slice(0, -1).join(", ")} and ${n.at(-1)}`;
}

/**
 * A travel day of several road legs against the limit (decision 58): the
 * drive to a port, a daytime ferry and the drive on are one day without a
 * night in between, so their driving is added up; the ferry does not count.
 */
export function dayLimit(day: DrivingDay, maxHours: number | null, mode: TransportMode): { over: boolean; text: string } {
  const word = travelWord(mode);
  const where = `${day.fromName} to ${day.toName} is one travel day (${legNumbers(day.roadLegIndexes)})`;
  if (maxHours === null) return { over: false, text: `${where}. The brief sets no limit on ${word}.` };
  const limit = Math.round(maxHours * 60);
  const over = day.measuredMinutes > limit;
  const verdict = over ? `over it by ${whole(duration(day.measuredMinutes - limit))}` : "within it";
  const summed = day.crossingsKnown
    ? `${whole(duration(day.measuredMinutes))} of ${word} together`
    : `${whole(duration(day.measuredMinutes))} together, door to door, since which part is a crossing is not known`;
  const between = day.connectionMinutes > 0 || day.legIndexes.length > day.roadLegIndexes.length ? " The connection in between does not count." : "";
  return {
    over,
    text: `${where}: ${summed}. The limit is ${whole(duration(limit))} of ${word} per day: ${verdict}.${between}`,
  };
}

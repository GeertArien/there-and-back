// Validation is a list of validators ("Summary, legs, validation" in
// docs/decisions.md). Each looks at one itinerary and returns its own
// violations; a later view adds a validator to the list instead of editing
// these.
import type { ConnectionMode, ConnectionRecord, ItineraryRecord, StopRecord, TripRecord } from "../repositories/types.js";

/**
 * A ferry or car shuttle train that the routing service found inside a road
 * leg (decision 47). A connection the people chose is not one of these: it
 * is a leg of its own (`Leg.connection`, decision 58).
 */
export interface LegCrossing {
  kind: "ferry" | "train";
  name: string | null;
  distanceKm: number;
  durationMinutes: number;
}

/** A chosen connection as its leg carries it (decision 58). */
export interface LegConnection {
  connectionId: string;
  mode: ConnectionMode;
  name: string;
  /** A ferry or car train carries the car; a flight, train or coach does not. */
  carriesCar: boolean;
  /** Entered from the operator's timetable, never computed; null = not known yet. */
  durationSeconds: number | null;
  durationSource: "entered";
  /** The great-circle distance between its two ends: approximate. */
  distanceMeters: number;
  distanceSource: "great-circle";
  nightsOnBoard: number;
  link: string | null;
}

export interface Leg {
  /** 0-based along the route; see "Summary, legs, validation" in docs/decisions.md. */
  index: number;
  /**
   * "road": routed by the routing service (it may still contain crossings it
   * found, decision 47). "connection": a chosen connection, not routed and
   * never driving (decision 58).
   */
  type: "road" | "connection";
  /**
   * null = the trip's origin, or an end of a connection (see
   * fromConnectionId). A connection's leg has the stop when the stop is at
   * its terminal, since the road leg between them is left out.
   */
  fromStopId: string | null;
  toStopId: string | null;
  /** The connection whose departure or arrival point this end is; null otherwise. */
  fromConnectionId: string | null;
  toConnectionId: string | null;
  /** The place at each end; null = the trip's origin. */
  fromPlaceId: string | null;
  toPlaceId: string | null;
  fromName: string;
  toName: string;
  /** The whole leg, door to door, crossings included. */
  distanceKm: number | null;
  durationMinutes: number | null;
  /** In route order; [] = all driving; null = unknown (or no route). */
  crossings: LegCrossing[] | null;
  /**
   * The leg without its crossings; equal to the totals when it has none,
   * null when the crossings are unknown. Rounded so that driving plus the
   * crossings is exactly the total.
   */
  drivingDistanceKm: number | null;
  drivingMinutes: number | null;
  /** Encoded polyline, precision 5. Left out (null) unless asked for; always null for a connection. */
  geometry: string | null;
  /** The chosen connection, for a leg of type "connection"; null for a road leg. */
  connection: LegConnection | null;
}

export interface Violation {
  code: string;
  severity: "error" | "warning";
  /** One sentence an LLM can act on. */
  message: string;
  stopId?: string;
  legIndex?: number;
  /** The chosen connection it is about (decision 58). */
  connectionId?: string;
  details?: Record<string, unknown>;
}

export interface ValidationContext {
  trip: TripRecord;
  itinerary: ItineraryRecord;
  /** In route order. */
  stops: StopRecord[];
  /** Chosen connections, in route order (decision 58). */
  connections: ConnectionRecord[];
  legs: Leg[];
  /** False when the routing service could not be reached; leg figures are then null. */
  routingAvailable: boolean;
}

export type ItineraryValidator = (ctx: ValidationContext) => Violation[];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const noStops: ItineraryValidator = ({ stops }) =>
  stops.length > 0
    ? []
    : [{ code: "no_stops", severity: "error", message: "This itinerary has no stops yet; add overnight stops with add_stop." }];

export const originMissing: ItineraryValidator = ({ trip }) =>
  trip.originLat !== null && trip.originLon !== null
    ? []
    : [
        {
          code: "origin_missing",
          severity: "warning",
          message:
            "The trip has no origin, so the drive out and back home is not counted; set it with update_brief.",
        },
      ];

export const totalNightsMissing: ItineraryValidator = ({ trip }) =>
  trip.totalNights !== null
    ? []
    : [
        {
          code: "total_nights_missing",
          severity: "warning",
          message: "The trip has no total number of nights, so the nights cannot be checked; set totalNights with update_brief.",
        },
      ];

/** Nights on board count towards the trip's nights (decision 58). */
export const nightsTotalMismatch: ItineraryValidator = ({ trip, stops, connections }) => {
  if (trip.totalNights === null || stops.length === 0) return [];
  const atStops = stops.reduce((sum, s) => sum + s.nights, 0);
  const onBoard = connections.reduce((sum, c) => sum + c.nightsOnBoard, 0);
  const actual = atStops + onBoard;
  if (actual === trip.totalNights) return [];
  const diff = trip.totalNights - actual;
  if (onBoard > 0) {
    const what = `The stops (${plural(atStops, "night")}) and the nights on board (${onBoard}) add up to ${plural(actual, "night")} but the trip has ${trip.totalNights}`;
    return [
      {
        code: "nights_total_mismatch",
        severity: "error",
        message:
          diff > 0
            ? `${what}; add ${plural(diff, "night")} to stops or add a stop.`
            : `${what}; remove ${plural(-diff, "night")} from stops or remove a stop.`,
        details: { expected: trip.totalNights, actual, nightsAtStops: atStops, nightsOnBoard: onBoard },
      },
    ];
  }
  return [
    {
      code: "nights_total_mismatch",
      severity: "error",
      message:
        diff > 0
          ? `The stops add up to ${plural(actual, "night")} but the trip has ${trip.totalNights}; add ${plural(diff, "night")} to stops or add a stop.`
          : `The stops add up to ${plural(actual, "night")} but the trip has ${trip.totalNights}; remove ${plural(-diff, "night")} from stops or remove a stop.`,
      details: { expected: trip.totalNights, actual },
    },
  ];
};

/** Minutes as "5 h 10", "4 h", "45 min". */
export function hoursAndMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, "0")}`;
}

/** "by ferry", "by shuttle train", or both. */
function crossingMeans(crossings: LegCrossing[]): string {
  const kinds = new Set(crossings.map((c) => c.kind));
  if (kinds.size > 1) return "by ferry and shuttle train";
  return kinds.has("train") ? "by shuttle train" : "by ferry";
}

/**
 * One travel day: the road legs driven between two nights, with the daytime
 * connections between them (decision 58). A night is spent at every stop and
 * on board an overnight connection; the origin starts and ends the trip. So
 * "Antwerp → IJmuiden, the overnight ferry, North Shields → Newcastle" is
 * two days, and with a daytime ferry the drive before and after it is one.
 * Without chosen connections every road leg is a day of its own.
 */
export interface DrivingDay {
  /** Every leg of the day in route order: its road legs and daytime connections. */
  legIndexes: number[];
  /** The road legs that have a route, in order. */
  roadLegIndexes: number[];
  fromName: string;
  toName: string;
  /** Driving only; null when a road leg's crossings are unknown. */
  drivingMinutes: number | null;
  /** What is compared with the limit: driving, or a leg's whole duration when its crossings are unknown. */
  measuredMinutes: number;
  /** The road legs door to door (found crossings included, chosen connections not). */
  durationMinutes: number;
  /** Ferries and shuttle trains the routing service found in the road legs. */
  crossingMinutes: number | null;
  /** The daytime connections in between, as entered (one not known yet counts 0). */
  connectionMinutes: number;
  crossingsKnown: boolean;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** The legs grouped into travel days; days without a routed road leg are left out. */
export function drivingDays(legs: Leg[]): DrivingDay[] {
  const days: DrivingDay[] = [];
  let current: Leg[] = [];
  const close = () => {
    const roads = current.filter((l) => l.type === "road" && l.durationMinutes !== null);
    if (roads.length > 0) {
      const known = roads.every((l) => l.crossings !== null && l.drivingMinutes !== null);
      days.push({
        legIndexes: current.map((l) => l.index),
        roadLegIndexes: roads.map((l) => l.index),
        fromName: current[0]!.fromName,
        toName: current.at(-1)!.toName,
        drivingMinutes: known ? sum(roads.map((l) => l.drivingMinutes!)) : null,
        measuredMinutes: sum(roads.map((l) => (known ? l.drivingMinutes! : (l.drivingMinutes ?? l.durationMinutes!)))),
        durationMinutes: sum(roads.map((l) => l.durationMinutes!)),
        crossingMinutes: known ? sum(roads.flatMap((l) => l.crossings!.map((c) => c.durationMinutes))) : null,
        connectionMinutes: sum(current.filter((l) => l.type === "connection").map((l) => l.durationMinutes ?? 0)),
        crossingsKnown: known,
      });
    }
    current = [];
  };
  for (const leg of legs) {
    if (leg.type === "connection" && (leg.connection?.nightsOnBoard ?? 0) > 0) {
      // The night on board ends the day before it; the day after starts at its arrival.
      close();
      continue;
    }
    current.push(leg);
    const endsAtNight = leg.toStopId !== null || (leg.type === "road" && leg.toConnectionId === null);
    if (endsAtNight) close();
  }
  close();
  return days;
}

/** One road leg over the limit: the violation as it was before travel days (decision 47). */
function legOverLimit(leg: Leg, allowedMinutes: number): Violation {
  const known = leg.crossings !== null && leg.drivingMinutes !== null;
  const actualMinutes = known ? leg.drivingMinutes! : leg.durationMinutes!;
  const crossings = leg.crossings ?? [];
  const crossingMinutes = known ? crossings.reduce((total, c) => total + c.durationMinutes, 0) : null;
  const limit = hoursAndMinutes(allowedMinutes);
  const takes = !known
    ? `takes ${hoursAndMinutes(actualMinutes)} in total, over the ${limit} driving limit (whether a ferry or shuttle train is part of it is unknown)`
    : crossings.length > 0
      ? `takes ${hoursAndMinutes(actualMinutes)} of driving (plus ${hoursAndMinutes(crossingMinutes!)} ${crossingMeans(crossings)}), over the ${limit} limit`
      : `takes ${hoursAndMinutes(actualMinutes)} of driving, over the ${limit} limit`;
  return {
    code: "leg_too_long",
    severity: "error",
    message: `The leg from ${leg.fromName} to ${leg.toName} ${takes}; add a stop in between or replace one of the stops.`,
    legIndex: leg.index,
    ...(leg.toStopId ? { stopId: leg.toStopId } : {}),
    details: {
      leg: { index: leg.index, fromName: leg.fromName, toName: leg.toName, fromStopId: leg.fromStopId, toStopId: leg.toStopId },
      /** What was compared with the limit: driving, or the whole leg when crossings are unknown. */
      actualMinutes,
      allowedMinutes,
      drivingMinutes: known ? leg.drivingMinutes : null,
      crossingMinutes,
      durationMinutes: leg.durationMinutes,
      crossingsKnown: known,
      ...(known
        ? {}
        : { note: "This leg's crossings are unknown, so its whole duration was compared with the driving limit." }),
    },
  };
}

/** A day of several road legs over the limit (decision 58): it names every leg of the day. */
function dayOverLimit(day: DrivingDay, legs: Leg[], allowedMinutes: number): Violation {
  const first = legs[day.legIndexes[0]!]!;
  const last = legs[day.legIndexes.at(-1)!]!;
  const connections = day.legIndexes.map((i) => legs[i]!).filter((l) => l.type === "connection");
  const via = connections.map((l) => l.connection!.name).join(" and ");
  const limit = hoursAndMinutes(allowedMinutes);
  const driving = day.crossingsKnown
    ? `${hoursAndMinutes(day.measuredMinutes)} of driving`
    : `${hoursAndMinutes(day.measuredMinutes)} on the road (a leg's crossings are unknown, so its whole duration counts)`;
  return {
    code: "leg_too_long",
    severity: "error",
    message:
      `The drive from ${day.fromName} to ${day.toName} is one day without a night in between (legs ${day.legIndexes.map((i) => i + 1).join(", ")}` +
      `${via ? `, with ${via} between them` : ""}) and takes ${driving}, over the ${limit} limit; ` +
      "add a stop in between, or choose an overnight connection.",
    legIndex: first.index,
    ...(last.toStopId ? { stopId: last.toStopId } : {}),
    details: {
      leg: { index: first.index, fromName: day.fromName, toName: day.toName, fromStopId: first.fromStopId, toStopId: last.toStopId },
      legIndexes: day.legIndexes,
      actualMinutes: day.measuredMinutes,
      allowedMinutes,
      drivingMinutes: day.drivingMinutes,
      crossingMinutes: day.crossingMinutes,
      connectionMinutes: day.connectionMinutes,
      durationMinutes: day.durationMinutes,
      crossingsKnown: day.crossingsKnown,
      ...(day.crossingsKnown
        ? {}
        : { note: "A leg's crossings are unknown, so its whole duration was compared with the driving limit." }),
    },
  };
}

/**
 * The limit is on driving per travel day (decisions 47 and 58): ferry,
 * shuttle-train and chosen-connection time does not count, and road legs not
 * separated by a night are added up. When a leg's crossings are unknown, its
 * whole duration counts, and the violation says so. A day of one road leg is
 * reported exactly as a leg always was.
 */
export const legTooLong: ItineraryValidator = ({ trip, legs }) => {
  if (trip.maxDriveHoursPerLeg === null) return [];
  const allowedMinutes = Math.round(trip.maxDriveHoursPerLeg * 60);
  return drivingDays(legs)
    .filter((day) => day.measuredMinutes > allowedMinutes)
    .map((day) =>
      day.roadLegIndexes.length === 1 ? legOverLimit(legs[day.roadLegIndexes[0]!]!, allowedMinutes) : dayOverLimit(day, legs, allowedMinutes),
    );
};

/** Road legs only: a chosen connection is not routed (decision 58). */
export const legUnroutable: ItineraryValidator = ({ legs, routingAvailable }) => {
  if (!routingAvailable) return [];
  return legs.flatMap((leg): Violation[] =>
    leg.type !== "road" || leg.durationMinutes !== null
      ? []
      : [
          {
            code: "leg_unroutable",
            severity: "error",
            message: `No route was found from ${leg.fromName} to ${leg.toName}; check both places' coordinates or replace one of them.`,
            legIndex: leg.index,
            ...(leg.toStopId ? { stopId: leg.toStopId } : {}),
            details: { leg: { index: leg.index, fromName: leg.fromName, toName: leg.toName } },
          },
        ],
  );
};

export const routingUnavailable: ItineraryValidator = ({ routingAvailable, legs }) =>
  routingAvailable || legs.length === 0
    ? []
    : [
        {
          code: "routing_unavailable",
          severity: "warning",
          message:
            "The routing service could not be reached, so distances and driving times are unknown for now; try get_itinerary again later and do not guess them.",
        },
      ];

/**
 * A chosen connection without a duration (decision 58): it is entered from
 * the operator's timetable and never guessed, so until then the door-to-door
 * totals are unknown.
 */
export const connectionDurationMissing: ItineraryValidator = ({ connections }) =>
  connections
    .filter((c) => !c.durationMinutes)
    .map((c) => ({
      code: "connection_duration_missing",
      severity: "warning" as const,
      message: `The connection "${c.name}" from ${c.fromPlace.name} to ${c.toPlace.name} has no duration yet; take it from the operator's published timetable (with the link) and set it with update_connection, never guess it.`,
      connectionId: c.id,
      details: { connectionId: c.id, durationMinutes: c.durationMinutes },
    }));

/**
 * The validators every itinerary goes through. Exported so a later view can
 * build its list as `[...VALIDATORS, itsOwn]` and pass it to createServices.
 */
export const VALIDATORS: ItineraryValidator[] = [
  noStops,
  originMissing,
  totalNightsMissing,
  nightsTotalMismatch,
  legTooLong,
  legUnroutable,
  routingUnavailable,
  connectionDurationMissing,
];

export function validate(validators: readonly ItineraryValidator[], ctx: ValidationContext): Violation[] {
  return validators.flatMap((v) => v(ctx));
}

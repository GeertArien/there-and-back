// Validation is a list of validators ("Summary, legs, validation" in
// docs/decisions.md). Each looks at one itinerary and returns its own
// violations; a later view adds a validator to the list instead of editing
// these.
import type { ItineraryRecord, StopRecord, TripRecord } from "../repositories/types.js";

export interface Leg {
  index: number;
  /** null = the trip's origin. */
  fromStopId: string | null;
  toStopId: string | null;
  fromName: string;
  toName: string;
  distanceKm: number | null;
  durationMinutes: number | null;
  /** Encoded polyline, precision 5. Left out (null) unless asked for. */
  geometry: string | null;
}

export interface Violation {
  code: string;
  severity: "error" | "warning";
  /** One sentence an LLM can act on. */
  message: string;
  stopId?: string;
  legIndex?: number;
  details?: Record<string, unknown>;
}

export interface ValidationContext {
  trip: TripRecord;
  itinerary: ItineraryRecord;
  /** In route order. */
  stops: StopRecord[];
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

export const nightsTotalMismatch: ItineraryValidator = ({ trip, stops }) => {
  if (trip.totalNights === null || stops.length === 0) return [];
  const actual = stops.reduce((sum, s) => sum + s.nights, 0);
  if (actual === trip.totalNights) return [];
  const diff = trip.totalNights - actual;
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

export const legTooLong: ItineraryValidator = ({ trip, legs }) => {
  if (trip.maxDriveHoursPerLeg === null) return [];
  const allowedMinutes = Math.round(trip.maxDriveHoursPerLeg * 60);
  return legs.flatMap((leg): Violation[] => {
    if (leg.durationMinutes === null || leg.durationMinutes <= allowedMinutes) return [];
    return [
      {
        code: "leg_too_long",
        severity: "error",
        message: `The leg from ${leg.fromName} to ${leg.toName} takes ${leg.durationMinutes} minutes, over the ${allowedMinutes}-minute limit; add a stop in between or replace one of the stops.`,
        legIndex: leg.index,
        ...(leg.toStopId ? { stopId: leg.toStopId } : {}),
        details: {
          leg: { index: leg.index, fromName: leg.fromName, toName: leg.toName, fromStopId: leg.fromStopId, toStopId: leg.toStopId },
          actualMinutes: leg.durationMinutes,
          allowedMinutes,
        },
      },
    ];
  });
};

export const legUnroutable: ItineraryValidator = ({ legs, routingAvailable }) => {
  if (!routingAvailable) return [];
  return legs.flatMap((leg): Violation[] =>
    leg.durationMinutes !== null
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
];

export function validate(validators: readonly ItineraryValidator[], ctx: ValidationContext): Violation[] {
  return validators.flatMap((v) => v(ctx));
}

// Small input-schema pieces shared by the tools. Inputs of tools bound to GET
// arrive as query strings, so the number and boolean helpers also accept
// their string forms. `z.coerce.boolean()` is not used on purpose: it turns
// the string "false" into true.
import { z } from "zod";

/** A boolean, or "true"/"false" from a query string. */
export function queryBoolean() {
  return z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean());
}

/** A whole number from min to max, or its decimal form from a query string. */
export function queryInt(min: number, max: number) {
  return z.preprocess(
    (v) => (typeof v === "string" && /^\s*-?\d+\s*$/.test(v) ? Number(v) : v),
    z.number().int().min(min).max(max),
  );
}

export const id = (what: string) => z.string().min(1).describe(`The ${what} id.`);

export const nights = () => z.number().int().min(1).describe("Nights at this stop; a whole number, at least 1.");

// A stop to add is a new place (placeName) or a copy of an existing stop
// (copyFromStopId). Both are optional fields, not a union, so the schema
// stays a plain object in JSON Schema for MCP, OpenAPI and the model; the
// service checks that exactly one is given.
export const newPlaceName = () =>
  z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("A new place: the town or area you sleep in, e.g. York. Leave out when you give copyFromStopId.");

export const copyFromStopId = () =>
  z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Instead of placeName: the id of an existing stop of this trip (from get_itinerary) to copy as a new stop, with its place, coordinates, nights, reason and ideas. " +
        "Use it to build an itinerary from parts of others: the copy gets a new id and the original stop stays as it is.",
    );

export const stopNights = () =>
  nights()
    .optional()
    .describe("Nights at this stop; a whole number, at least 1. Required with placeName; with copyFromStopId it replaces the copied stop's nights.");

export const lat = () => z.number().min(-90).max(90);
export const lon = () => z.number().min(-180).max(180);

export const country = () =>
  z
    .string()
    .regex(/^[A-Za-z]{2}$/, "Use a two-letter ISO country code, e.g. GB.")
    .describe("Optional two-letter ISO country code to help find the place, e.g. GB.");

export const httpLink = () =>
  z
    .string()
    .url()
    .regex(/^https?:\/\//i, "Use an http or https link.")
    .describe("An http(s) URL.");

export const ideaInput = () =>
  z.object({
    title: z.string().trim().min(1).describe("What to do or see, e.g. Roman Baths."),
    note: z.string().optional().describe("A short note: why, opening times, tips."),
    link: httpLink().optional(),
    bookAhead: z.boolean().optional().describe("True when it has to be booked before the trip."),
  });

/** How the get_itinerary shape is described in tool descriptions. */
export const SHAPE =
  "the itinerary with its stops (ideas, and arrival/departure dates when the trip has a start date), a summary (total nights, end date, legs and totals split into driving and crossings, longest leg by driving time, book-ahead ideas) and violations to fix";

/** What get_itinerary's figures mean; in its description. */
export const LEG_FIGURES =
  "Each leg has distanceKm/durationMinutes for the whole leg door to door, its crossings (ferries and car shuttle trains such as the Channel Tunnel, each with distanceKm and durationMinutes) and drivingDistanceKm/drivingMinutes without them; the summary's totals are split the same way. A crossing is never driving: report it apart, e.g. \"240 km of driving plus a 58 km shuttle train (35 min)\". crossings null means unknown; then say the driving share is unknown. The per-leg drive limit applies to drivingMinutes.";

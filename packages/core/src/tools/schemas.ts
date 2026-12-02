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
  "the itinerary with its stops (ideas, and arrival/departure dates when the trip has a start date), a summary (total nights, end date, legs with distance and duration from the routing service, totals, longest leg, book-ahead ideas) and violations to fix";

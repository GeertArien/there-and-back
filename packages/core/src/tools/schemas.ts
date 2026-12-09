// Small input-schema pieces shared by the tools. Inputs of tools bound to GET
// arrive as query strings, so the number and boolean helpers also accept
// their string forms. `z.coerce.boolean()` is not used on purpose: it turns
// the string "false" into true.
import { z } from "zod";
import { IDEA_KINDS } from "../services/idea-kinds.js";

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

// A stop's place is given one of three ways: an existing place of the trip
// (placeId), a place by name (placeName: found among the trip's places or
// added), or the place of an existing stop (copyFromStopId). All three are
// optional fields, not a union, so the schema stays a plain object in JSON
// Schema for MCP, OpenAPI and the model; the service checks that exactly
// one is given.
export const stopPlaceId = () =>
  z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("A place of this trip (its id from list_places, get_trip or get_itinerary). Leave out when you give placeName or copyFromStopId.");

export const newPlaceName = () =>
  z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "The town or area you sleep in, by name, e.g. York. The trip's own place of that name (or at the same spot) is used when there is one, so a place is never added twice; otherwise it is added as a new place, looked up by name unless you give lat and lon. Leave out when you give placeId or copyFromStopId.",
    );

export const copyFromStopId = () =>
  z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Instead of placeId: the id of an existing stop of this trip (from get_itinerary). The new stop is at that stop's place and, unless you give nights, has its nights; the place's description and ideas are shared, not copied. " +
        "Use it to build an itinerary from parts of others: the new stop gets a new id and the original stop stays as it is.",
    );

export const stopNights = () =>
  nights()
    .optional()
    .describe("Nights at this stop; a whole number, at least 1. Required with placeId and placeName; with copyFromStopId the copied stop's nights by default.");

export const placeDescription = () =>
  z
    .string()
    .optional()
    .describe(
      "Only used when the place is new to the trip: one paragraph on what the place is and why it is in the plan, for these two people. A place the trip already has keeps its shared description (the result's notices say so); change that with update_place.",
    );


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
    kind: ideaKindInput().optional(),
    bookAhead: z.boolean().optional().describe("True when it has to be booked before the trip."),
  });

/** An idea's kind (decision 58), described once for every tool that takes it. */
export const ideaKindInput = () =>
  z
    .enum(IDEA_KINDS)
    .describe(
      'What kind of idea: "see" (a sight, a view, a museum), "eat" (somewhere to eat or drink), "do" (an activity, a walk, a tour), ' +
        '"transport" (getting there or getting around: lines, passes, stations, parking) or "other". Default "other".',
    );

/** The star scale, said once wherever stars can be read or set (decision 56). */
export const STARS =
  "stars: 3 = must see, 2 = want to, 1 = maybe, 0 = not starred (starred is the old yes/no, stars > 0).";

/** How the get_itinerary shape is described in tool descriptions. */
export const SHAPE =
  "the itinerary with its stops (each with nights, arrival/departure dates when the trip has a start date, and its place: placeId, placeName, coordinates, description, stars, region, country, ideas, commentsCount and a cover image), its images (one per place in route order), a summary (total nights, end date, legs and totals split into driving and crossings, longest leg by driving time, book-ahead ideas) and violations to fix";

/** How the get_place shape is described in tool descriptions. */
export const PLACE_SHAPE =
  "the place (id, name, lat, lon, description, stars, region, country, ideasCount, commentsCount, and usedIn: every stop at it, with itineraryId, itineraryName, stopId and nights) with its ideas, its comments (author, text, when) and its pictures (images, cover first, each with url, thumbUrl, credit, license and sourcePageUrl; hiddenImages; imagesPending while they are still being looked up)";

/** Said wherever pictures appear, so they are not described from imagination. */
export const IMAGES_NOTE =
  "Pictures come from a picture service (Wikipedia and Wikimedia Commons), with credit and licence; you do not need to describe or mention them, and you can only choose among them, never add your own.";

/** Said by every tool that changes a place, its ideas or its comments. */
export const SHARED =
  "A place is shared: the change shows in every itinerary that uses it.";

/** What get_itinerary's figures mean; in its description. */
export const LEG_FIGURES =
  "Each leg has distanceKm/durationMinutes for the whole leg door to door, its crossings (ferries and car shuttle trains such as the Channel Tunnel, each with distanceKm and durationMinutes) and drivingDistanceKm/drivingMinutes without them; the summary's totals are split the same way. A crossing is never driving: report it apart, e.g. \"240 km of driving plus a 58 km shuttle train (35 min)\". crossings null means unknown; then say the driving share is unknown. The per-leg drive limit applies to drivingMinutes.";

// Turning a typed place name into a stop: when the lookup finds places far
// apart ("Whitby" in Yorkshire and in Cheshire), the people pick one; when
// the matches are the same town (a centre and its station), the first is it.
import { ApiError } from "@/lib/api";
import type { PlaceMatch } from "@/lib/stop-types";

/** Matches closer than this to the first are the same place. */
const SAME_PLACE_KM = 25;

function km(a: PlaceMatch, b: PlaceMatch): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** The matches worth choosing between: the first, and those far enough from every earlier one. */
export function distinctPlaces(matches: PlaceMatch[]): PlaceMatch[] {
  const out: PlaceMatch[] = [];
  for (const m of matches) {
    if (out.every((o) => km(o, m) > SAME_PLACE_KM)) out.push(m);
  }
  return out;
}

export type PlaceLookup =
  | { kind: "found"; place: PlaceMatch }
  | { kind: "choose"; places: PlaceMatch[] }
  | { kind: "none" };

/** What a lookup's matches mean for the form. */
export function lookupResult(matches: PlaceMatch[]): PlaceLookup {
  const distinct = distinctPlaces(matches);
  if (distinct.length === 0) return { kind: "none" };
  if (distinct.length === 1) return { kind: "found", place: distinct[0]! };
  return { kind: "choose", places: distinct };
}

/**
 * The sentence to show when a place is not found: the first sentence of the
 * server's message (core's placeNotFoundMessage), without the hint for models.
 */
export const notFoundText = (name: string) =>
  `Could not find "${name}": try another spelling or a nearby town, or add the country.`;

/** A place the server could not find: update_stop and add_stop answer invalid_input with `{ place }`. */
export function placeNotFound(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== "invalid_input") return null;
  const place = (error.details as { place?: unknown } | undefined)?.place;
  return typeof place === "string" ? place : null;
}

/**
 * The server's message for one input field. Schema errors answer
 * `invalid_input` with zod's issues in `details` (`path` names the field);
 * the issue's own message ("Use an http or https link.") is what to show.
 */
export function fieldError(error: unknown, field: string): string | null {
  if (!(error instanceof ApiError) || error.code !== "invalid_input" || !Array.isArray(error.details)) return null;
  const messages = (error.details as Array<{ path?: unknown; message?: unknown }>)
    .filter((issue) => Array.isArray(issue.path) && issue.path[0] === field && typeof issue.message === "string")
    .map((issue) => issue.message as string);
  // zod's own "Invalid url" comes with the tool's clearer sentence; prefer the tool's.
  return messages.find((m) => m !== "Invalid url") ?? (messages.length ? "Use an http or https link." : null);
}

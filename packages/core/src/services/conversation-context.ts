// Where a person was in the app when they sent a message (decision 58), and
// the short note the model reads with that message. The context comes from
// the browser, so it is only a hint: every id is checked against the trip
// and dropped when it is not the trip's, and it never grants access to
// anything. The note is built here from current data, so "add a night here"
// and "what is there to eat here" resolve to the right stop or place.
import type { Repositories } from "../repositories/types.js";

/** The views the web app has today; any other short name is kept and described generically. */
export const CONTEXT_VIEWS = ["brief", "itineraries", "itinerary", "leg", "places", "place", "stop", "changes", "sharing"] as const;

export interface ChatContext {
  /** e.g. "place"; see CONTEXT_VIEWS. */
  view: string;
  itineraryId?: string;
  placeId?: string;
  stopId?: string;
  /** 0 = from the origin to the first stop; the number of stops = back to the origin. */
  legIndex?: number;
}

const VIEW = /^[a-z][a-z-]{0,39}$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * The context as sent, cut down to what it may hold: a view name and ids
 * that look like ids. Anything else is left out rather than refused, since
 * an old or newer web app may send a little more or less. Null when there
 * is no usable view.
 */
export function parseContext(raw: unknown): ChatContext | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.view !== "string" || !VIEW.test(r.view)) return null;
  const id = (v: unknown) => (typeof v === "string" && ID.test(v) ? v : undefined);
  const itineraryId = id(r.itineraryId);
  const placeId = id(r.placeId);
  const stopId = id(r.stopId);
  const legIndex = typeof r.legIndex === "number" && Number.isInteger(r.legIndex) && r.legIndex >= 0 && r.legIndex <= 1000 ? r.legIndex : undefined;
  return {
    view: r.view,
    ...(itineraryId ? { itineraryId } : {}),
    ...(placeId ? { placeId } : {}),
    ...(stopId ? { stopId } : {}),
    ...(legIndex !== undefined ? { legIndex } : {}),
  };
}

const STAR_WORDS = ["no stars", "1 star (maybe)", "2 stars (want to)", "3 stars (must see)"];

/** A name typed by a person, on one line and quoted, so it cannot pass for the app's own words. */
const quoted = (name: string) => `"${name.replace(/[\r\n"<>]+/g, " ").trim().slice(0, 120)}"`;

/** How the model is shown the note: one block, clearly the app's. */
export const CONTEXT_OPEN = "<context>";
export const CONTEXT_CLOSE = "</context>";

export interface ResolvedContext {
  /** What is stored with the message: only the ids that belong to the trip. */
  context: ChatContext;
  /** The note the model reads before the person's words. */
  note: string;
}

/**
 * Checks a context against the trip and builds the note. Ids of another
 * trip, or of nothing, are dropped; a stop fills in its itinerary and
 * place. Null when nothing is left to say.
 */
export async function resolveContext(
  repos: Pick<Repositories, "trips" | "itineraries" | "places">,
  tripId: string,
  raw: unknown,
): Promise<ResolvedContext | null> {
  const parsed = parseContext(raw);
  if (!parsed) return null;
  const trip = await repos.trips.findById(tripId);
  if (!trip) return null;

  const stop = parsed.stopId ? await repos.itineraries.findStop(parsed.stopId) : null;
  let itinerary = parsed.itineraryId ? await repos.itineraries.findById(parsed.itineraryId) : null;
  if (itinerary && itinerary.tripId !== tripId) itinerary = null;
  // A stop counts only inside the trip, and inside the itinerary when one was named too.
  const stopItinerary = stop ? (itinerary?.id === stop.itineraryId ? itinerary : await repos.itineraries.findById(stop.itineraryId)) : null;
  const okStop = stop && stopItinerary && stopItinerary.tripId === tripId && (!itinerary || itinerary.id === stop.itineraryId) ? stop : null;
  if (okStop && !itinerary) itinerary = stopItinerary;
  let place = parsed.placeId ? await repos.places.findById(parsed.placeId) : null;
  if (place && place.tripId !== tripId) place = null;
  if (!place && okStop) place = await repos.places.findById(okStop.placeId);
  const stops = itinerary?.stops ?? [];
  const legIndex = itinerary && parsed.legIndex !== undefined && parsed.legIndex <= stops.length ? parsed.legIndex : undefined;

  const context: ChatContext = {
    view: parsed.view,
    ...(itinerary ? { itineraryId: itinerary.id } : {}),
    ...(place ? { placeId: place.id } : {}),
    ...(okStop ? { stopId: okStop.id } : {}),
    ...(legIndex !== undefined ? { legIndex } : {}),
  };

  const itineraryText = itinerary
    ? `the itinerary ${quoted(itinerary.name)} (itinerary id ${itinerary.id}${itinerary.chosen ? ", the chosen one" : ""}): ${stops.length} stop${stops.length === 1 ? "" : "s"}, ${stops.reduce((n, s) => n + s.nights, 0)} nights`
    : null;
  const placeText = place
    ? `the place ${quoted(place.name)} (place id ${place.id}): ${STAR_WORDS[place.stars] ?? STAR_WORDS[0]}${
        place.region || place.country ? `, in ${[place.region, place.country].filter(Boolean).join(", ")}` : ""
      }, ${place.ideas.length} idea${place.ideas.length === 1 ? "" : "s"}`
    : null;

  let what: string;
  switch (parsed.view) {
    case "brief":
      what = "the trip's brief";
      break;
    case "itineraries":
      what = "the list of the trip's itineraries";
      break;
    case "places":
      what = "the list of the trip's places";
      break;
    case "changes":
      what = "the list of changes to the trip";
      break;
    case "sharing":
      what = "who the trip is shared with";
      break;
    case "leg": {
      if (!itinerary || legIndex === undefined) {
        what = itineraryText ? `a leg of ${itineraryText}` : "a leg of an itinerary";
        break;
      }
      const origin = trip.originName ? `${quoted(trip.originName)} (the origin)` : "the origin";
      const from = legIndex === 0 ? origin : quoted(stops[legIndex - 1]!.place.name);
      const to = legIndex === stops.length ? origin : quoted(stops[legIndex]!.place.name);
      what = `leg ${legIndex + 1} of ${stops.length + 1} (legIndex ${legIndex}), from ${from} to ${to}, in ${itineraryText}`;
      break;
    }
    case "stop":
      if (okStop && itinerary) {
        what = `the stop at ${quoted(okStop.place.name)} (stop id ${okStop.id}, place id ${okStop.placeId}): stop ${okStop.position + 1} of ${stops.length}, ${okStop.nights} night${okStop.nights === 1 ? "" : "s"}, in ${itineraryText}`;
      } else what = "a stop page";
      break;
    case "place":
      what = placeText ?? "a place page";
      break;
    case "itinerary":
      what = itineraryText ?? "an itinerary page";
      break;
    default:
      what = `the app's "${parsed.view}" page`;
  }
  const lines = [`The person is looking at ${what}.`];
  // Something named besides what the view itself describes (a place picked on an itinerary's map).
  if (placeText && parsed.view !== "place" && parsed.view !== "stop") lines.push(`Also in view: ${placeText}.`);
  if (itineraryText && !["itinerary", "stop", "leg"].includes(parsed.view)) lines.push(`Also in view: ${itineraryText}.`);
  return { context, note: [CONTEXT_OPEN, ...lines, CONTEXT_CLOSE].join("\n") };
}

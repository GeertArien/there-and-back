import { z } from "zod";
import { defineTool } from "./define.js";
import { CONNECTION_MODES } from "../repositories/types.js";
import {
  CONNECTION_RULES,
  LEG_FIGURES,
  SHAPE,
  connectionEnd,
  httpLink,
  copyFromStopId,
  country,
  id,
  ideaInput,
  lat,
  lon,
  newPlaceName,
  placeDescription,
  queryBoolean,
  stopNights,
  stopPlaceId,
} from "./schemas.js";

const stopInput = z.object({
  placeId: stopPlaceId(),
  placeName: newPlaceName(),
  copyFromStopId: copyFromStopId(),
  lat: lat().optional(),
  lon: lon().optional(),
  country: country().optional(),
  nights: stopNights(),
  description: placeDescription(),
  ideas: z
    .array(ideaInput())
    .optional()
    .describe("Things to do there, added to the place (shared by every itinerary that uses it); ideas the place already has (same title and link) are left out."),
});

// A chosen connection inside create_itinerary (decision 58).
const connectionInput = z.object({
  beforeStopIndex: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("The 0-based index in stops of the stop it comes right before; 0 = straight from the origin, stops.length (the default) = after the last stop, on the way home."),
  from: connectionEnd("The departure point: the terminal, station or airport"),
  to: connectionEnd("The arrival point"),
  mode: z.enum(CONNECTION_MODES as [string, ...string[]]).describe('"ferry", "car_train", "flight", "train", "coach" or "other".'),
  name: z.string().trim().min(1).describe('Operator and route, e.g. "DFDS IJmuiden – Newcastle".'),
  durationMinutes: z.number().int().min(0).nullable().optional().describe("Whole minutes from the operator's published timetable; null when not found. Never guessed."),
  nightsOnBoard: z.number().int().min(0).max(14).optional().describe("1 for an overnight sailing or sleeper, 0 (default) for a daytime one."),
  link: httpLink().nullable().optional().describe("The operator's page for it."),
  note: z.string().optional(),
});

export const itineraryTools = [
  defineTool({
    name: "list_itineraries",
    title: "List itineraries",
    description: `Lists a trip's itineraries. detail "compact" (default) gives id, name, theme, chosen, creator, the stops (stopId, placeId, placeName, nights) and a few pictures of its places (images); "full" gives for each ${SHAPE}, which is long.`,
    input: z.object({
      tripId: id("trip"),
      detail: z.enum(["compact", "full"]).optional().describe('"compact" (default) or "full".'),
    }),
    mutates: false,
    rest: { method: "GET", path: "/trips/:tripId/itineraries" },
    run: async ({ services }, { tripId, detail }) => ({
      itineraries:
        detail === "full"
          ? await services.itineraries.list(tripId, "full")
          : await services.itineraries.list(tripId, "compact"),
    }),
  }),

  defineTool({
    name: "get_itinerary",
    title: "Get an itinerary",
    description: `Returns ${SHAPE}. ${LEG_FIGURES} Use it to check an itinerary after changing it; every distance, driving time and crossing you mention must come from here. Leg geometry is left out unless includeGeometry is true.`,
    input: z.object({
      itineraryId: id("itinerary"),
      includeGeometry: queryBoolean().optional().describe("Include each leg's encoded polyline (long). Default false."),
    }),
    mutates: false,
    rest: { method: "GET", path: "/itineraries/:itineraryId" },
    run: ({ services }, { itineraryId, includeGeometry }) =>
      services.itineraries.get(itineraryId, { includeGeometry: includeGeometry ?? false }),
  }),

  defineTool({
    name: "create_itinerary",
    title: "Create an itinerary",
    description:
      "Creates one complete itinerary for a trip: a name, a one-sentence theme and the overnight stops in route order (the route starts and ends at the trip's origin, which is not a stop). " +
      "Each stop is a place with a number of nights. Give its place as placeId (one of the trip's places, see list_places), placeName (the trip's place of that name is reused, otherwise a new place is added; without lat and lon it is looked up by name, add country to help) or copyFromStopId (the place, and by default the nights, of an existing stop of this trip). " +
      "Places are shared between itineraries: their description, ideas and comments show in every itinerary that uses them. Reuse the trip's places where they fit, those with most stars first; to mix parts of existing itineraries, give their stops as copyFromStopId (the originals stay unchanged). " +
      "connections (optional) are chosen ferries, car trains, flights, trains or coaches between stops, each placed before a stop by beforeStopIndex; see add_connection for the rules. " +
      `Returns the changeId, ${SHAPE}, and notices when an existing place was reused in a way worth knowing. Fix any violations before presenting it.`,
    input: z.object({
      tripId: id("trip"),
      name: z.string().trim().min(1).describe("A short name, e.g. Slow North."),
      theme: z.string().describe("One sentence on the character of this option."),
      stops: z.array(stopInput).describe("The overnight stops in order."),
      connections: z
        .array(connectionInput)
        .optional()
        .describe(`Chosen connections in the route, e.g. an overnight ferry out and another home. ${CONNECTION_RULES}`),
    }),
    mutates: true,
    rest: { method: "POST", path: "/trips/:tripId/itineraries" },
    run: ({ services, actor }, { connections, ...input }) =>
      services.itineraries.create(actor, {
        ...input,
        ...(connections
          ? { connections: connections.map((c) => ({ ...c, mode: c.mode as (typeof CONNECTION_MODES)[number] })) }
          : {}),
      }),
  }),

  defineTool({
    name: "update_itinerary",
    title: "Rename an itinerary",
    description: `Changes an itinerary's name and/or theme. Returns the changeId and ${SHAPE}.`,
    input: z.object({
      itineraryId: id("itinerary"),
      name: z.string().trim().min(1).optional(),
      theme: z.string().optional(),
    }),
    mutates: true,
    rest: { method: "PATCH", path: "/itineraries/:itineraryId" },
    run: ({ services, actor }, { itineraryId, ...input }) => services.itineraries.update(actor, itineraryId, input),
  }),

  defineTool({
    name: "copy_itinerary",
    title: "Copy an itinerary",
    description: `Copies an itinerary with all its stops and connections (new ones with new ids, at the same shared places) so you can change the copy and keep the original. The copy is not chosen. Returns the changeId and the copy as ${SHAPE}.`,
    input: z.object({
      itineraryId: id("itinerary"),
      name: z.string().trim().min(1).optional().describe('The copy\'s name; default "Copy of <name>".'),
    }),
    mutates: true,
    rest: { method: "POST", path: "/itineraries/:itineraryId/copy" },
    run: ({ services, actor }, { itineraryId, name }) => services.itineraries.copy(actor, itineraryId, name),
  }),

  defineTool({
    name: "choose_itinerary",
    title: "Choose an itinerary",
    description: `Marks the itinerary as the one you will travel; any other chosen itinerary of the trip is unchosen. chosen: false clears the choice. Returns the changeId and ${SHAPE}.`,
    input: z.object({
      itineraryId: id("itinerary"),
      chosen: z.boolean().optional().describe("Default true."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/itineraries/:itineraryId/choose" },
    run: ({ services, actor }, { itineraryId, chosen }) =>
      services.itineraries.choose(actor, itineraryId, chosen ?? true),
  }),

  defineTool({
    name: "delete_itinerary",
    title: "Delete an itinerary",
    description: "Deletes an itinerary with its stops and connections; their places stay among the trip's places. It can be brought back with undo_last_change. Returns the changeId.",
    input: z.object({ itineraryId: id("itinerary") }),
    mutates: true,
    rest: { method: "DELETE", path: "/itineraries/:itineraryId" },
    run: ({ services, actor }, { itineraryId }) => services.itineraries.delete(actor, itineraryId),
  }),
];

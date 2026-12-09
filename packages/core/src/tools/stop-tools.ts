import { z } from "zod";
import { defineTool } from "./define.js";
import {
  SHAPE,
  copyFromStopId,
  country,
  id,
  lat,
  lon,
  newPlaceName,
  nights,
  placeDescription,
  stopNights,
  stopPlaceId,
} from "./schemas.js";

export const stopTools = [
  defineTool({
    name: "add_stop",
    title: "Add a stop",
    description:
      "Adds an overnight stop to an itinerary, after its last stop or at a 0-based position in its sequence of stops and connections. Give its place as placeId (a place of this trip), placeName (the trip's place of that name is reused, otherwise a new place is added) or copyFromStopId (the place of a stop in another itinerary of the same trip; that stop stays where it is). " +
      "A new place without lat and lon is looked up by name; add country to help, or use find_place first when the name is ambiguous. " +
      `Returns the changeId, ${SHAPE}, and notices when an existing place was reused in a way worth knowing (e.g. a description that was not applied).`,
    input: z.object({
      itineraryId: id("itinerary"),
      placeId: stopPlaceId(),
      placeName: newPlaceName(),
      copyFromStopId: copyFromStopId(),
      lat: lat().optional(),
      lon: lon().optional(),
      country: country().optional(),
      nights: stopNights(),
      description: placeDescription(),
      position: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("0-based place in the route, stops and connections counted together (see items in get_itinerary); default: right after the last stop."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/itineraries/:itineraryId/stops" },
    run: ({ services, actor }, input) => services.stops.add(actor, input),
  }),

  defineTool({
    name: "update_stop",
    title: "Change a stop",
    description:
      "Changes a stop's nights, or puts it at another place (placeId, or placeName: the trip's place of that name is reused, otherwise a new place is added) while it keeps its id and position. " +
      "It does not change the place itself: to rename a place, correct its coordinates or change its description in every itinerary at once, use update_place. " +
      `Returns the changeId, ${SHAPE}, and notices when an existing place was reused in a way worth knowing.`,
    input: z.object({
      stopId: id("stop"),
      nights: nights().optional(),
      placeId: stopPlaceId().describe("Another place of this trip for this stop."),
      placeName: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Another place for this stop, by name: the trip's place of that name is reused, otherwise it is added (looked up unless you give lat and lon)."),
      lat: lat().optional(),
      lon: lon().optional(),
      country: country().optional(),
      description: placeDescription(),
    }),
    mutates: true,
    rest: { method: "PATCH", path: "/stops/:stopId" },
    run: ({ services, actor }, { stopId, ...input }) => services.stops.update(actor, stopId, input),
  }),

  defineTool({
    name: "move_stop",
    title: "Move a stop",
    description:
      "Moves a stop to another 0-based position in its itinerary, or into another itinerary of the same trip (toItineraryId), where it leaves the itinerary it was in. The stop keeps its id and its place. To use a place in a new itinerary and keep the old one as it is, use placeId or copyFromStopId with create_itinerary or add_stop instead. " +
      `Returns the changeId and the target as ${SHAPE}; when it moved between itineraries, also fromItinerary in the same shape.`,
    input: z.object({
      stopId: id("stop"),
      toItineraryId: id("target itinerary").optional().describe("Leave out to reorder within the same itinerary."),
      position: z.number().int().min(0).describe("0-based place in the target itinerary, stops and connections counted together (see items in get_itinerary)."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/stops/:stopId/move" },
    run: ({ services, actor }, { stopId, ...input }) => services.stops.move(actor, stopId, input),
  }),

  defineTool({
    name: "remove_stop",
    title: "Remove a stop",
    description: `Removes a stop from its itinerary. Its place stays among the trip's places, with its ideas and comments. Returns the changeId and ${SHAPE}.`,
    input: z.object({ stopId: id("stop") }),
    mutates: true,
    rest: { method: "DELETE", path: "/stops/:stopId" },
    run: ({ services, actor }, { stopId }) => services.stops.remove(actor, stopId),
  }),
];

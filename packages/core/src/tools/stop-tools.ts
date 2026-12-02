import { z } from "zod";
import { defineTool } from "./define.js";
import { SHAPE, country, httpLink, id, lat, lon, nights } from "./schemas.js";

export const stopTools = [
  defineTool({
    name: "add_stop",
    title: "Add a stop",
    description:
      "Adds an overnight stop to an itinerary, at the end or at a 0-based position. Without lat and lon the place is looked up by name; add country to help, or use find_place first when the name is ambiguous. " +
      `Returns the changeId and ${SHAPE}.`,
    input: z.object({
      itineraryId: id("itinerary"),
      placeName: z.string().trim().min(1).describe("The town or area you sleep in, e.g. York."),
      lat: lat().optional(),
      lon: lon().optional(),
      country: country().optional(),
      nights: nights(),
      reason: z.string().optional().describe("One paragraph: why this stop."),
      position: z.number().int().min(0).optional().describe("0-based place in the route; default: at the end."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/itineraries/:itineraryId/stops" },
    run: ({ services, actor }, input) => services.stops.add(actor, input),
  }),

  defineTool({
    name: "update_stop",
    title: "Change a stop",
    description:
      "Changes a stop's place, nights or reason; leave out what stays the same. A new placeName without lat and lon is looked up again. The stop keeps its id and ideas. " +
      `Returns the changeId and ${SHAPE}.`,
    input: z.object({
      stopId: id("stop"),
      placeName: z.string().trim().min(1).optional(),
      lat: lat().optional(),
      lon: lon().optional(),
      country: country().optional(),
      nights: nights().optional(),
      reason: z.string().optional(),
    }),
    mutates: true,
    rest: { method: "PATCH", path: "/stops/:stopId" },
    run: ({ services, actor }, { stopId, ...input }) => services.stops.update(actor, stopId, input),
  }),

  defineTool({
    name: "move_stop",
    title: "Move a stop",
    description:
      "Moves a stop to another 0-based position in its itinerary, or into another itinerary of the same trip (toItineraryId), e.g. to mix two options. The stop keeps its id and its ideas. " +
      `Returns the changeId and the target as ${SHAPE}; when it moved between itineraries, also fromItinerary in the same shape.`,
    input: z.object({
      stopId: id("stop"),
      toItineraryId: id("target itinerary").optional().describe("Leave out to reorder within the same itinerary."),
      position: z.number().int().min(0).describe("0-based place in the target itinerary."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/stops/:stopId/move" },
    run: ({ services, actor }, { stopId, ...input }) => services.stops.move(actor, stopId, input),
  }),

  defineTool({
    name: "remove_stop",
    title: "Remove a stop",
    description: `Removes a stop and its ideas from its itinerary. Returns the changeId and ${SHAPE}.`,
    input: z.object({ stopId: id("stop") }),
    mutates: true,
    rest: { method: "DELETE", path: "/stops/:stopId" },
    run: ({ services, actor }, { stopId }) => services.stops.remove(actor, stopId),
  }),

  defineTool({
    name: "add_idea",
    title: "Add an idea",
    description:
      "Adds something to do or see at a stop. Set bookAhead when it must be booked before the trip; those are listed in the summary. " +
      `Returns the changeId, the new ideaId and ${SHAPE}.`,
    input: z.object({
      stopId: id("stop"),
      title: z.string().trim().min(1).describe("What to do or see, e.g. Roman Baths."),
      note: z.string().optional().describe("A short note: why, opening times, tips."),
      link: httpLink().optional(),
      bookAhead: z.boolean().optional().describe("True when it has to be booked before the trip."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/stops/:stopId/ideas" },
    run: ({ services, actor }, input) => services.ideas.add(actor, input),
  }),

  defineTool({
    name: "update_idea",
    title: "Change an idea",
    description: `Changes an idea's title, note, link (null removes it) or bookAhead. Returns the changeId and ${SHAPE}.`,
    input: z.object({
      ideaId: id("idea"),
      title: z.string().trim().min(1).optional(),
      note: z.string().optional(),
      link: httpLink().nullable().optional(),
      bookAhead: z.boolean().optional(),
    }),
    mutates: true,
    rest: { method: "PATCH", path: "/ideas/:ideaId" },
    run: ({ services, actor }, { ideaId, ...input }) => services.ideas.update(actor, ideaId, input),
  }),

  defineTool({
    name: "remove_idea",
    title: "Remove an idea",
    description: `Removes an idea from its stop. Returns the changeId and ${SHAPE}.`,
    input: z.object({ ideaId: id("idea") }),
    mutates: true,
    rest: { method: "DELETE", path: "/ideas/:ideaId" },
    run: ({ services, actor }, { ideaId }) => services.ideas.remove(actor, ideaId),
  }),
];

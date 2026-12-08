import { z } from "zod";
import { defineTool } from "./define.js";
import { STARS, country, id, lat, lon } from "./schemas.js";

const origin = z
  .object({
    name: z.string().trim().min(1).describe("The place the trip starts and ends, e.g. Ghent."),
    lat: lat().optional(),
    lon: lon().optional(),
    country: country().optional(),
  })
  .describe("Where the trip starts and ends. Without lat and lon the name is looked up.");

const briefFields = {
  brief: z.string().optional().describe("The free-text brief: what the two of you want from this trip."),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.")
    .nullable()
    .optional()
    .describe("The first day, YYYY-MM-DD; null clears it. Stop dates are worked out from it."),
  origin: origin.nullable().optional(),
  transportMode: z.enum(["car", "bicycle"]).optional().describe("How you travel between stops."),
  totalNights: z.number().int().min(1).nullable().optional().describe("Nights away in total; the stops' nights must add up to it."),
  maxDriveHoursPerLeg: z
    .number()
    .positive()
    .nullable()
    .optional()
    .describe("The longest acceptable drive (or ride) between two stops, in hours. Ferry and shuttle-train time does not count."),
  paceRules: z
    .string()
    .optional()
    .describe('How nights are spread, in words, e.g. "at least 2 nights per stop, 3 in cities".'),
  interests: z.array(z.string()).optional().describe("What you like, e.g. coast walks, castles, food markets."),
  constraints: z.array(z.string()).optional().describe("Hard limits, e.g. no ferries, dog comes along."),
};

export const tripTools = [
  defineTool({
    name: "list_trips",
    title: "List trips",
    description:
      "Lists the trips you can see (your own and those shared with you), newest first, with id, title, start date, origin, total nights, your role (owner or member), who the trip is shared with, and cover (a few pictures of its places, for the app). Use it to find a trip's id.",
    input: z.object({}),
    mutates: false,
    rest: { method: "GET", path: "/trips" },
    run: async ({ services, actor }) => ({ trips: await services.trips.list(actor) }),
  }),

  defineTool({
    name: "create_trip",
    title: "Create a trip",
    description:
      "Creates a new trip with a title and any brief fields known so far. You become its owner; it is private to you until you share it (share_trip). Returns the trip and the changeId. Fill in the rest later with update_brief.",
    input: z.object({
      title: z.string().trim().min(1).describe("A short name, e.g. UK summer 2027."),
      ...briefFields,
    }),
    mutates: true,
    rest: { method: "POST", path: "/trips" },
    run: ({ services, actor }, input) => services.trips.create(actor, input),
  }),

  defineTool({
    name: "get_trip",
    title: "Get a trip",
    description:
      `Returns a trip's brief (dates, origin, transport, total nights, max drive per leg, pace rules, interests, constraints), a compact list of its itineraries (id, name, theme, whether it is chosen, who made it, and the stops with stopId, placeId, placeName and nights) a compact list of its places (id, name, stars, region, usedInCount: how many itineraries use it; most stars first), your role (owner or member), who it is shared with (members) and cover pictures (the itineraries carry a few too). ${STARS} Start here before working on a trip; list_places and get_place give a place's description, ideas and comments.`,
    input: z.object({ tripId: id("trip") }),
    mutates: false,
    rest: { method: "GET", path: "/trips/:tripId" },
    run: ({ services, actor }, { tripId }) => services.trips.get(tripId, actor),
  }),

  defineTool({
    name: "update_brief",
    title: "Update the brief",
    description:
      "Changes any of the trip's brief fields; leave out the ones that stay the same. An origin without lat and lon is looked up by name (add country to help). Returns the updated trip and the changeId.",
    input: z.object({
      tripId: id("trip"),
      title: z.string().trim().min(1).optional().describe("A new trip title."),
      ...briefFields,
    }),
    mutates: true,
    rest: { method: "PATCH", path: "/trips/:tripId" },
    run: ({ services, actor }, { tripId, ...input }) => services.trips.updateBrief(actor, tripId, input),
  }),
];

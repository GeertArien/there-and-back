import { z } from "zod";
import { defineTool } from "./define.js";
import { country, id, queryInt } from "./schemas.js";

export const changeTools = [
  defineTool({
    name: "list_changes",
    title: "List changes",
    description:
      "Lists a trip's recent changes, newest first: id, seq, who made it, action, a one-sentence summary, when, and whether it is undone. Use it to see what changed or to pick a change to undo.",
    input: z.object({
      tripId: id("trip"),
      limit: queryInt(1, 100).optional().describe("How many; default 20, at most 100."),
    }),
    mutates: false,
    rest: { method: "GET", path: "/trips/:tripId/changes" },
    run: async ({ services }, { tripId, limit }) => ({ changes: await services.changes.list(tripId, limit ?? 20) }),
  }),

  defineTool({
    name: "undo_last_change",
    title: "Undo a change",
    description:
      "Undoes the newest change of the trip that is not undone yet, putting back the exact earlier state (same ids); call it again to go further back. With changeId it undoes that change instead, unless a later change touched the same itinerary or the brief (then it answers conflict). There is no redo. Returns what was undone and the restored itineraries in the get_itinerary shape.",
    input: z.object({
      tripId: id("trip"),
      changeId: id("change").optional().describe("A specific change from list_changes; default: the newest."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/trips/:tripId/undo" },
    run: async ({ services, actor }, { tripId, changeId }) => {
      const outcome = await services.changes.undo(tripId, actor, changeId);
      // Show what came back, in the same shape as every other itinerary mutation.
      const itineraries = [];
      for (const itineraryId of outcome.restoredItineraryIds) {
        itineraries.push(await services.itineraries.get(itineraryId));
      }
      return { ...outcome, itineraries };
    },
  }),

  defineTool({
    name: "find_place",
    title: "Find a place",
    description:
      "Looks a place name up and returns matches (name, label, lat, lon, country), best first. Use it when a name is ambiguous, then pass the chosen lat and lon to add_stop, create_itinerary or update_brief.",
    input: z.object({
      query: z.string().trim().min(1).describe("A place name, e.g. Newport."),
      country: country().optional(),
      limit: queryInt(1, 10).optional().describe("How many matches; default 5, at most 10."),
    }),
    mutates: false,
    rest: { method: "GET", path: "/places" },
    run: async ({ services }, { query, country, limit }) => ({
      places: await services.places.find(query, { ...(country ? { country } : {}), limit: limit ?? 5 }),
    }),
  }),
];

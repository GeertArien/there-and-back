import { z } from "zod";
import { defineTool } from "./define.js";
import { IMAGES_NOTE, PLACE_SHAPE, SHARED, STARS, country, httpLink, id, ideaKindInput, lat, lon, stopPlaceId } from "./schemas.js";

const commentText = () => z.string().trim().min(1).max(4000).describe("The comment, in plain words.");

// Places (decision 48): every location used now or earlier in a trip's
// itineraries, with what is attached to it. Ideas belong to places, so their
// tools are here too.
export const placeTools = [
  defineTool({
    name: "list_places",
    title: "List places",
    description:
      "Lists the trip's places: every location its itineraries use now or used before, plus places collected for later. Each has id, name, lat, lon, description, stars, region and country (e.g. Wales, United Kingdom; \"\" when unknown), ideasCount, commentsCount, usedIn (every stop at it: itineraryId, itineraryName, stopId, nights; empty when no itinerary uses it) and image (its cover picture, or null). Most stars first, then by name. " +
      `${STARS} Read it before planning, to reuse places (give their placeId in create_itinerary or add_stop); places with stars are the ones the two of you want, 3 the most. ` +
      "When you list places for the people, group them by region (and by country when there are several), as the app does.",
    input: z.object({ tripId: id("trip") }),
    mutates: false,
    rest: { method: "GET", path: "/trips/:tripId/places" },
    run: async ({ services }, { tripId }) => ({ places: await services.places.list(tripId) }),
  }),

  defineTool({
    name: "get_place",
    title: "Get a place",
    description: `Returns ${PLACE_SHAPE}. Read a place's comments before changing it. ${IMAGES_NOTE}`,
    input: z.object({ placeId: id("place") }),
    mutates: false,
    rest: { method: "GET", path: "/places/:placeId" },
    run: ({ services }, { placeId }) => services.places.get(placeId),
  }),

  defineTool({
    name: "refresh_place_images",
    title: "Look a place's pictures up again",
    description:
      "Forgets a place's cached pictures and looks them up again in the background (for example after the place was renamed and the pictures still show something else). Changes nothing in the trip and cannot be undone; the chosen cover and hidden pictures stay. " +
      `Returns ${PLACE_SHAPE}, with imagesPending true until the new pictures arrive.`,
    input: z.object({ placeId: id("place") }),
    // It changes the picture cache, not the trip: no change-log entry and no changeId.
    mutates: true,
    rest: { method: "POST", path: "/places/:placeId/images/refresh" },
    run: ({ services }, { placeId }) => services.places.refreshImages(placeId),
  }),

  defineTool({
    name: "create_place",
    title: "Add a place",
    description:
      "Adds a place to the trip without putting it in an itinerary, to collect it for later. Without lat and lon it is looked up by name (add country to help). Refused (conflict, with details.placeId) when the trip already has it. " +
      `Returns the changeId and ${PLACE_SHAPE}.`,
    input: z.object({
      tripId: id("trip"),
      name: z.string().trim().min(1).describe("What you call the place, e.g. Bath."),
      lat: lat().optional(),
      lon: lon().optional(),
      country: country().optional(),
      description: z.string().optional().describe("One paragraph: what the place is and why it might be in the plan."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/trips/:tripId/places" },
    run: ({ services, actor }, input) => services.places.create(actor, input),
  }),

  defineTool({
    name: "update_place",
    title: "Change a place",
    description:
      `Changes a place: its name, its coordinates (lat and lon together, e.g. after find_place), its description, its stars, its region or country, or which of its pictures is the cover and which are hidden. Leave out what stays the same. ${STARS} ${SHARED} ` +
      "Region and country are looked up when the place is added or moved; set them only when the people ask (e.g. Cotswolds instead of England), null puts the lookup back. " +
      "To put a stop at another place instead, use update_stop. " +
      `Returns the changeId and ${PLACE_SHAPE}.`,
    input: z.object({
      placeId: id("place"),
      name: z.string().trim().min(1).optional().describe("A new name; the coordinates stay."),
      lat: lat().optional(),
      lon: lon().optional(),
      description: z.string().optional().describe("The shared description: what the place is and why it is in the plan."),
      stars: z.number().int().min(0).max(3).optional().describe("3 = must see, 2 = want to, 1 = maybe, 0 = none."),
      starred: z
        .boolean()
        .optional()
        .describe("Old form of stars, still accepted: true gives one star when it has none, false removes the stars. Prefer stars."),
      region: z
        .string()
        .max(80)
        .nullable()
        .optional()
        .describe('The group the place is listed under, e.g. "Highlands"; a typed value stays until the place moves. null = look it up again.'),
      country: z.string().max(80).nullable().optional().describe("The country's name, e.g. United Kingdom. null = look it up again."),
      coverImageUrl: z
        .string()
        .url()
        .nullable()
        .optional()
        .describe("The url of one of the place's pictures (from get_place images) to show first; null = the first picture."),
      hiddenImageUrls: z
        .array(z.string().url())
        .max(50)
        .optional()
        .describe("The urls of the pictures to hide (from get_place images or hiddenImages): the whole list; [] shows them all."),
    }),
    mutates: true,
    rest: { method: "PATCH", path: "/places/:placeId" },
    run: ({ services, actor }, { placeId, ...input }) => services.places.update(actor, placeId, input),
  }),

  defineTool({
    name: "delete_place",
    title: "Delete a place",
    description:
      "Deletes a place with its ideas and comments. Only a place no itinerary uses: otherwise it answers conflict naming those itineraries. It can be brought back with undo_last_change. Returns the changeId.",
    input: z.object({ placeId: id("place") }),
    mutates: true,
    rest: { method: "DELETE", path: "/places/:placeId" },
    run: ({ services, actor }, { placeId }) => services.places.delete(actor, placeId),
  }),

  defineTool({
    name: "add_place_comment",
    title: "Comment on a place",
    description:
      `Adds a comment to a place, written by you (the comment shows who wrote it and when). Only add a comment when the people ask for one. ${SHARED} ` +
      `Returns the changeId, the new commentId and ${PLACE_SHAPE}.`,
    input: z.object({ placeId: id("place"), text: commentText() }),
    mutates: true,
    rest: { method: "POST", path: "/places/:placeId/comments" },
    run: ({ services, actor }, { placeId, text }) => services.places.addComment(actor, placeId, text),
  }),

  defineTool({
    name: "update_place_comment",
    title: "Change a comment",
    description: `Changes the text of a comment on a place; it keeps its author. Returns the changeId and ${PLACE_SHAPE}.`,
    input: z.object({ commentId: id("comment"), text: commentText() }),
    mutates: true,
    rest: { method: "PATCH", path: "/comments/:commentId" },
    run: ({ services, actor }, { commentId, text }) => services.places.updateComment(actor, commentId, text),
  }),

  defineTool({
    name: "remove_place_comment",
    title: "Remove a comment",
    description: `Removes a comment from a place. Returns the changeId and ${PLACE_SHAPE}.`,
    input: z.object({ commentId: id("comment") }),
    mutates: true,
    rest: { method: "DELETE", path: "/comments/:commentId" },
    run: ({ services, actor }, { commentId }) => services.places.removeComment(actor, commentId),
  }),

  defineTool({
    name: "add_idea",
    title: "Add an idea",
    description:
      `Adds something to do or see at a place (placeId), or at the place of a stop (stopId). ${SHARED} Set bookAhead when it must be booked before the trip; those are listed in each itinerary's summary. ` +
      'Give it a kind: "see", "eat", "do", "transport" (public transport and getting around: lines, passes, stations; local transport is kept as ideas, not planned) or "other". ' +
      `Returns the changeId, the new ideaId and ${PLACE_SHAPE}.`,
    input: z.object({
      placeId: stopPlaceId().describe("The place; leave out when you give stopId."),
      stopId: z.string().trim().min(1).optional().describe("Instead of placeId: a stop, whose place gets the idea."),
      title: z.string().trim().min(1).describe("What to do or see, e.g. Roman Baths."),
      note: z.string().optional().describe("A short note: why, opening times, tips."),
      link: httpLink().optional(),
      kind: ideaKindInput().optional(),
      bookAhead: z.boolean().optional().describe("True when it has to be booked before the trip."),
    }),
    mutates: true,
    rest: { method: "POST", path: "/ideas" },
    run: ({ services, actor }, input) => services.ideas.add(actor, input),
  }),

  defineTool({
    name: "update_idea",
    title: "Change an idea",
    description: `Changes an idea's title, note, link (null removes it), kind or bookAhead. ${SHARED} Returns the changeId and ${PLACE_SHAPE}.`,
    input: z.object({
      ideaId: id("idea"),
      title: z.string().trim().min(1).optional(),
      note: z.string().optional(),
      link: httpLink().nullable().optional(),
      kind: ideaKindInput().optional(),
      bookAhead: z.boolean().optional(),
    }),
    mutates: true,
    rest: { method: "PATCH", path: "/ideas/:ideaId" },
    run: ({ services, actor }, { ideaId, ...input }) => services.ideas.update(actor, ideaId, input),
  }),

  defineTool({
    name: "remove_idea",
    title: "Remove an idea",
    description: `Removes an idea from its place. ${SHARED} Returns the changeId and ${PLACE_SHAPE}.`,
    input: z.object({ ideaId: id("idea") }),
    mutates: true,
    rest: { method: "DELETE", path: "/ideas/:ideaId" },
    run: ({ services, actor }, { ideaId }) => services.ideas.remove(actor, ideaId),
  }),
];

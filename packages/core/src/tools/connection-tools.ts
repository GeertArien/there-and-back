import { z } from "zod";
import { CONNECTION_MODES } from "../repositories/types.js";
import { defineTool } from "./define.js";
import { CONNECTION_RULES, SHAPE, connectionEnd, httpLink, id } from "./schemas.js";

const mode = () =>
  z
    .enum(CONNECTION_MODES as [string, ...string[]])
    .describe(
      'How it travels: "ferry" or "car_train" (a car shuttle such as the Channel Tunnel) take the car along; "flight", "train" and "coach" do not; "other" for anything else long-distance.',
    );

const name = () =>
  z.string().trim().min(1).describe('The operator and route, e.g. "DFDS IJmuiden – Newcastle" or "LNER York – Edinburgh".');

const durationMinutes = () =>
  z
    .number()
    .int()
    .min(0)
    .nullable()
    .describe(
      "How long it takes, in whole minutes, departure to arrival, as the operator's or carrier's published timetable says (e.g. DFDS's 17 h 30 overnight sailing = 1050). Look it up (web search when you have it) and give the link; never guess or work it out from a distance. null = not known yet (a warning asks for it).",
    );

const nightsOnBoard = () =>
  z
    .number()
    .int()
    .min(0)
    .max(14)
    .describe("Nights spent on board: 1 for an overnight ferry or sleeper train, 0 for a daytime connection (the default). They count towards the trip's nights.");

const note = () => z.string().describe("A short note, e.g. a cabin to book or the check-in time.");

const placement = {
  position: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("0-based place in the itinerary's sequence of stops and connections (0 = right after leaving the origin)."),
  afterStopId: id("stop").optional().describe("Put it right after this stop of the itinerary."),
  beforeStopId: id("stop").optional().describe("Put it right before this stop of the itinerary."),
};

export const connectionTools = [
  defineTool({
    name: "add_connection",
    title: "Add a connection",
    description:
      "Adds a chosen long-distance connection to an itinerary: a particular ferry, car train, flight, train or coach between two points of the route, e.g. the overnight DFDS ferry from IJmuiden to Newcastle. " +
      "Use it when the people want a particular connection, or the route clearly needs one; the routing service picks its own way between stops and cannot be told to take a particular ferry or flight. " +
      `${CONNECTION_RULES} ` +
      "Where it goes: afterStopId or beforeStopId (a stop of this itinerary), or position; by default at the end, on the way home. " +
      `Returns the changeId, connectionId, ${SHAPE}, and notices when an existing place was reused in a way worth knowing. Check the violations and the night total afterwards and tell the people what changed.`,
    input: z.object({
      itineraryId: id("itinerary"),
      from: connectionEnd("The departure point: the terminal, station or airport it leaves from"),
      to: connectionEnd("The arrival point: the terminal, station or airport it arrives at"),
      mode: mode(),
      name: name(),
      durationMinutes: durationMinutes().optional(),
      nightsOnBoard: nightsOnBoard().optional(),
      link: httpLink().nullable().optional().describe("The operator's or carrier's page for this connection (timetable or booking)."),
      note: note().optional(),
      ...placement,
    }),
    mutates: true,
    rest: { method: "POST", path: "/itineraries/:itineraryId/connections" },
    run: ({ services, actor }, input) =>
      services.connections.add(actor, {
        ...input,
        mode: input.mode as (typeof CONNECTION_MODES)[number],
      }),
  }),

  defineTool({
    name: "update_connection",
    title: "Change a connection",
    description:
      "Changes a chosen connection: its departure or arrival point (another place), mode, name, durationMinutes (from the operator's published timetable, never guessed; null when not known), nightsOnBoard, link or note. It keeps its id and its place in the route. " +
      `Returns the changeId and ${SHAPE}.`,
    input: z.object({
      connectionId: id("connection"),
      from: connectionEnd("Another departure point").optional(),
      to: connectionEnd("Another arrival point").optional(),
      mode: mode().optional(),
      name: name().optional(),
      durationMinutes: durationMinutes().optional(),
      nightsOnBoard: nightsOnBoard().optional(),
      link: httpLink().nullable().optional().describe("The operator's page; null removes it."),
      note: note().optional(),
    }),
    mutates: true,
    rest: { method: "PATCH", path: "/connections/:connectionId" },
    run: ({ services, actor }, { connectionId, mode, ...input }) =>
      services.connections.update(actor, connectionId, {
        ...input,
        ...(mode !== undefined ? { mode: mode as (typeof CONNECTION_MODES)[number] } : {}),
      }),
  }),

  defineTool({
    name: "move_connection",
    title: "Move a connection",
    description:
      "Moves a chosen connection to another place in its itinerary's route: right after or before a stop (afterStopId, beforeStopId) or to a 0-based position in the sequence of stops and connections. It keeps its id. " +
      `Returns the changeId and ${SHAPE}.`,
    input: z.object({ connectionId: id("connection"), ...placement }),
    mutates: true,
    rest: { method: "POST", path: "/connections/:connectionId/move" },
    run: ({ services, actor }, { connectionId, ...input }) => services.connections.move(actor, connectionId, input),
  }),

  defineTool({
    name: "remove_connection",
    title: "Remove a connection",
    description: `Removes a chosen connection from its itinerary; the route then goes by road between its neighbours again. Its two places stay among the trip's places. Returns the changeId and ${SHAPE}.`,
    input: z.object({ connectionId: id("connection") }),
    mutates: true,
    rest: { method: "DELETE", path: "/connections/:connectionId" },
    run: ({ services, actor }, { connectionId }) => services.connections.remove(actor, connectionId),
  }),
];

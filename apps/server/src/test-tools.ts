import { z } from "zod";
import { ToolError, type Actor, type Services, type ToolDef } from "@there-and-back/core";

/**
 * The fake tools never reach a service, so the adapter tests hand them an
 * empty stand-in (as core's own runTool tests do).
 */
export const NO_SERVICES = {} as Services;

/**
 * Stand-in tools for the adapter tests. The adapters know no tool by name,
 * so these cover every binding shape: GET with path and query params, POST
 * with a path param and a body, POST with no body, PATCH, DELETE, a mutating
 * one, and one that fails with each error code.
 */
export function fakeTools() {
  const calls: { tool: string; input: unknown; actor: Actor }[] = [];
  const record =
    (tool: string): ToolDef["run"] =>
    async (ctx, input) => {
      calls.push({ tool, input, actor: ctx.actor });
      return { tool, input };
    };

  const tools: ToolDef[] = [
    {
      name: "list_trips",
      title: "List trips",
      description: "Lists every trip.",
      input: z.object({}),
      mutates: false,
      rest: { method: "GET", path: "/trips" },
      run: record("list_trips"),
    },
    {
      name: "list_changes",
      title: "List changes",
      description: "Lists the changes of a trip, newest first.",
      input: z.object({
        tripId: z.string().min(1).describe("The trip."),
        limit: z.coerce.number().int().min(1).max(100).optional().describe("How many."),
      }),
      mutates: false,
      rest: { method: "GET", path: "/trips/:tripId/changes" },
      run: record("list_changes"),
    },
    {
      name: "add_stop",
      title: "Add a stop",
      description: "Adds an overnight stop to an itinerary.",
      input: z.object({
        itineraryId: z.string().min(1),
        placeName: z.string().min(1),
        nights: z.number().int().min(1),
      }),
      mutates: true,
      rest: { method: "POST", path: "/itineraries/:itineraryId/stops" },
      run: record("add_stop"),
    },
    {
      name: "choose_itinerary",
      title: "Choose an itinerary",
      description: "Marks an itinerary as the chosen one.",
      input: z.object({ itineraryId: z.string().min(1) }),
      mutates: true,
      rest: { method: "POST", path: "/itineraries/:itineraryId/choose" },
      run: record("choose_itinerary"),
    },
    {
      name: "update_stop",
      title: "Update a stop",
      description: "Changes a stop's nights or reason.",
      input: z.object({ stopId: z.string().min(1), nights: z.number().int().min(1).optional(), reason: z.string().optional() }),
      mutates: true,
      rest: { method: "PATCH", path: "/stops/:stopId" },
      run: record("update_stop"),
    },
    {
      name: "remove_stop",
      title: "Remove a stop",
      description: "Removes a stop.",
      input: z.object({ stopId: z.string().min(1) }),
      mutates: true,
      rest: { method: "DELETE", path: "/stops/:stopId" },
      run: record("remove_stop"),
    },
    {
      name: "fail",
      title: "Fail",
      description: "Fails with the given code.",
      input: z.object({ code: z.string() }),
      mutates: false,
      rest: { method: "GET", path: "/fail" },
      run: async (_ctx, input) => {
        const { code } = input as { code: string };
        if (code === "crash") throw new Error("database exploded");
        throw new ToolError(code as never, `Failed with ${code}.`, code === "conflict" ? { changeId: "c1" } : undefined);
      },
    },
  ];
  return { tools, calls };
}

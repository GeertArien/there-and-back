import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolError, type Actor, type Services, type ToolDef } from "@there-and-back/core";
import { buildMcpServer, type McpServerOptions, type PromptDef } from "./server.js";

// Fake tools: the adapter knows no tool by name, so a handful of stand-ins
// covers its mechanics (registry.test.ts runs the real registry). They never
// reach a service, hence the empty stand-in.
const seen: Actor[] = [];

const TOOLS: ToolDef[] = [
  {
    name: "get_trip",
    title: "Get a trip",
    description: "Returns a trip.",
    input: z.object({ tripId: z.string().min(1), withStops: z.boolean().optional() }),
    mutates: false,
    rest: { method: "GET", path: "/trips/:tripId" },
    run: async (ctx, input) => {
      seen.push(ctx.actor);
      return { trip: input };
    },
  },
  {
    name: "crash",
    title: "Crash",
    description: "Fails unexpectedly.",
    input: z.object({}),
    mutates: false,
    rest: { method: "GET", path: "/crash" },
    run: async () => {
      throw new Error("database exploded");
    },
  },
  {
    name: "remove_stop",
    title: "Remove a stop",
    description: "Removes a stop.",
    input: z.object({ stopId: z.string() }),
    mutates: true,
    rest: { method: "DELETE", path: "/stops/:stopId" },
    run: async (_ctx, input) => {
      throw new ToolError("not_found", `No stop ${(input as { stopId: string }).stopId}.`);
    },
  },
];

const PROMPTS: PromptDef[] = [
  {
    name: "brief_interview",
    title: "Brief interview",
    description: "Asks about the trip.",
    arguments: [
      { name: "tripId", description: "The trip.", required: true },
      { name: "tone", description: "How to ask.", required: false },
    ],
    render: (args) => `Interview for ${args.tripId}${args.tone ? ` (${args.tone})` : ""}.`,
  },
];

async function connect(options: Partial<McpServerOptions> = {}) {
  const server = buildMcpServer({ tools: TOOLS, services: {} as Services, prompts: PROMPTS, ...options });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe("buildMcpServer", () => {
  afterEach(() => {
    seen.length = 0;
  });

  it("is named there-and-back", async () => {
    const { client, close } = await connect();
    expect(client.getServerVersion()?.name).toBe("there-and-back");
    await close();
  });

  it("lists every tool with its title, description, input schema and read-only hint", async () => {
    const { client, close } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["get_trip", "crash", "remove_stop"]);
    const getTrip = tools.find((t) => t.name === "get_trip")!;
    expect(getTrip).toMatchObject({
      title: "Get a trip",
      description: "Returns a trip.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: { tripId: { type: "string" }, withStops: { type: "boolean" } },
        required: ["tripId"],
      },
    });
    expect(tools.find((t) => t.name === "remove_stop")!.annotations).toMatchObject({ readOnlyHint: false });
    await close();
  });

  it("runs a tool and answers its result as JSON text, as the ai actor", async () => {
    const { client, close } = await connect({ actorLabel: "Claude Desktop" });
    const res = await client.callTool({ name: "get_trip", arguments: { tripId: "t1" } });
    expect(res.isError).toBeFalsy();
    const content = res.content as { type: string; text: string }[];
    expect(content).toHaveLength(1);
    expect(JSON.parse(content[0]!.text)).toEqual({ trip: { tripId: "t1" } });
    expect(seen).toEqual([{ kind: "ai", label: "Claude Desktop" }]);
    await close();
  });

  it("labels the actor 'MCP client' when no name is given", async () => {
    const { client, close } = await connect();
    await client.callTool({ name: "get_trip", arguments: { tripId: "t1" } });
    expect(seen).toEqual([{ kind: "ai", label: "MCP client" }]);
    await close();
  });

  it("answers a tool error with isError and the structured error", async () => {
    const { client, close } = await connect();
    const res = await client.callTool({ name: "remove_stop", arguments: { stopId: "s9" } });
    expect(res.isError).toBe(true);
    const text = (res.content as { text: string }[])[0]!.text;
    expect(JSON.parse(text)).toEqual({ error: { code: "not_found", message: "No stop s9." } });
    await close();
  });

  it("refuses arguments that do not match the schema", async () => {
    const { client, close } = await connect();
    const res = await client.callTool({ name: "get_trip", arguments: { tripId: 3 } });
    expect(res.isError).toBe(true);
    expect(seen).toEqual([]);
    await close();
  });

  it("lists the prompts with their arguments", async () => {
    const { client, close } = await connect();
    const { prompts } = await client.listPrompts();
    expect(prompts).toEqual([
      expect.objectContaining({
        name: "brief_interview",
        title: "Brief interview",
        description: "Asks about the trip.",
        arguments: [
          { name: "tripId", description: "The trip.", required: true },
          { name: "tone", description: "How to ask.", required: false },
        ],
      }),
    ]);
    await close();
  });

  it("renders a prompt as one user message", async () => {
    const { client, close } = await connect();
    const res = await client.getPrompt({ name: "brief_interview", arguments: { tripId: "t1" } });
    expect(res.messages).toEqual([{ role: "user", content: { type: "text", text: "Interview for t1." } }]);
    const toned = await client.getPrompt({ name: "brief_interview", arguments: { tripId: "t1", tone: "brief" } });
    expect(toned.messages[0]!.content).toEqual({ type: "text", text: "Interview for t1 (brief)." });
    await close();
  });

  it("hands an unexpected error to onError and answers a generic internal error", async () => {
    const errors: Array<[string, unknown]> = [];
    const { client, close } = await connect({ onError: (tool, err) => void errors.push([tool, err]) });
    const res = await client.callTool({ name: "crash", arguments: {} });
    expect(res.isError).toBe(true);
    const text = (res.content as { text: string }[])[0]!.text;
    expect(JSON.parse(text)).toEqual({ error: { code: "internal", message: "Something went wrong while running crash." } });
    expect(errors).toHaveLength(1);
    expect(errors[0]![0]).toBe("crash");
    expect((errors[0]![1] as Error).message).toBe("database exploded");
    await close();
  });
});

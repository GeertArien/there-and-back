import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FLOWS, TOOLS } from "@there-and-back/core";
import { createTestServices, type TestServices } from "@there-and-back/core/testing";
import { buildMcpServer } from "./server.js";

/**
 * The real tool registry and flows over MCP, with the SDK's own client, on
 * the real services with a fresh test database and the fake geo services.
 */
describe("the real registry over MCP", () => {
  let t: TestServices;
  let client: Client;
  let close: () => Promise<void>;

  beforeAll(async () => {
    t = await createTestServices();
    const server = buildMcpServer({ tools: TOOLS, services: t.services, prompts: FLOWS, actorLabel: "Test client" });
    client = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    close = async () => {
      await client.close();
      await server.close();
    };
  });

  afterAll(async () => {
    await close();
    await t.cleanup();
  });

  const json = (res: Awaited<ReturnType<Client["callTool"]>>) =>
    JSON.parse((res.content as { text: string }[])[0]!.text) as Record<string, unknown>;

  it("lists all 39 tools with usable input schemas", async () => {
    const { tools } = await client.listTools();
    // 21 from stage 1, the place tools, the sharing tools and the connection
    // tools (decision 58). Web search now comes from tool servers (decision
    // 53), which are the assistant's only.
    expect(tools).toHaveLength(39);
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["list_places", "add_place_comment", "add_connection"]));
    expect(tools.map((t) => t.name)).not.toContain("web_search");
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort());
    for (const tool of tools) {
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.inputSchema.type).toBe("object");
      for (const [key, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        expect(Object.keys(schema as object).length, `${tool.name}.${key}`).toBeGreaterThan(0);
      }
    }

    // A preprocess helper renders as its inner type.
    const getItinerary = tools.find((t) => t.name === "get_itinerary")!;
    expect(getItinerary.inputSchema.properties!.includeGeometry).toMatchObject({ type: "boolean" });
    expect(tools.find((t) => t.name === "list_changes")!.inputSchema.properties!.limit).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 100,
    });

    // The nested stops array of create_itinerary.
    const create = tools.find((t) => t.name === "create_itinerary")!;
    expect(create.inputSchema.required).toEqual(expect.arrayContaining(["tripId", "name", "theme", "stops"]));
    const stops = create.inputSchema.properties!.stops as {
      type: string;
      items: { type: string; properties: Record<string, Record<string, unknown>>; required?: string[] };
    };
    expect(stops.type).toBe("array");
    expect(stops.items.type).toBe("object");
    // A stop's place is an existing place, a name or another stop's place:
    // all optional fields of one plain object (core checks that one is given),
    // so nothing in it is required by the schema.
    expect(stops.items.required ?? []).toEqual([]);
    expect(stops.items.properties.placeName).toMatchObject({ type: "string", minLength: 1 });
    expect(stops.items.properties.copyFromStopId).toMatchObject({ type: "string", minLength: 1 });
    expect(stops.items.properties.placeId).toMatchObject({ type: "string", minLength: 1 });
    expect(stops.items.properties.description).toMatchObject({ type: "string" });
    expect(stops.items.properties).not.toHaveProperty("reason");
    expect(stops.items.properties.nights).toMatchObject({ type: "integer", minimum: 1 });
    expect(stops.items.properties.ideas).toMatchObject({ type: "array" });
    expect(create.annotations).toMatchObject({ readOnlyHint: false });
    expect(getItinerary.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("creates a trip and an itinerary, and reads it back", async () => {
    const trip = json(
      await client.callTool({
        name: "create_trip",
        arguments: { title: "MCP trip", origin: { name: "Ghent", lat: 51.05434, lon: 3.71742 }, totalNights: 3 },
      }),
    ) as { trip: { id: string } };

    // Bath is looked up by name (the fake geocoder); York has coordinates.
    const created = await client.callTool({
      name: "create_itinerary",
      arguments: {
        tripId: trip.trip.id,
        name: "Two stops",
        theme: "A test.",
        stops: [
          { placeName: "Bath", country: "GB", nights: 1, description: "Baths." },
          { placeName: "York", lat: 53.95996, lon: -1.08729, nights: 2, description: "Walls.", ideas: [{ title: "Minster" }] },
        ],
      },
    });
    expect(created.isError).toBeFalsy();
    const { itinerary } = json(created) as {
      itinerary: {
        id: string;
        createdBy: string;
        stops: { placeName: string; lat: number; ideas: unknown[] }[];
        summary: {
          totalNights: number;
          legs: { distanceKm: number | null; durationMinutes: number | null; crossings: unknown[] | null; drivingMinutes: number | null }[];
          totalDrivingMinutes: number | null;
          totalDurationMinutes: number | null;
          crossingsCount: number | null;
        };
        violations: { code: string }[];
      };
    };
    expect(itinerary.createdBy).toBe("ai");
    expect(itinerary.stops.map((s) => s.placeName)).toEqual(["Bath", "York"]);
    expect(itinerary.stops[0]!.lat).toBeCloseTo(51.38106, 4);
    expect(itinerary.stops[1]!.ideas).toHaveLength(1);
    expect(itinerary.summary.totalNights).toBe(3);
    expect(itinerary.summary.legs).toHaveLength(3);
    expect(itinerary.summary.legs.every((l) => (l.distanceKm ?? 0) > 0)).toBe(true);
    // Driving and crossings come apart (all driving here: no crossings, same figures).
    expect(itinerary.summary.legs.every((l) => Array.isArray(l.crossings) && l.drivingMinutes === l.durationMinutes)).toBe(true);
    expect(itinerary.summary.crossingsCount).toBe(0);
    expect(itinerary.summary.totalDrivingMinutes).toBe(itinerary.summary.totalDurationMinutes);
    expect(itinerary.violations.map((v) => v.code)).not.toContain("nights_total_mismatch");

    // MCP clients send real booleans; the preprocess helper takes them as is.
    const read = json(await client.callTool({ name: "get_itinerary", arguments: { itineraryId: itinerary.id, includeGeometry: true } })) as {
      summary: { legs: { geometry: string | null }[] };
    };
    expect(read.summary.legs.every((l) => typeof l.geometry === "string")).toBe(true);

    const { changes } = json(await client.callTool({ name: "list_changes", arguments: { tripId: trip.trip.id, limit: 1 } })) as {
      changes: { action: string; actor: unknown }[];
    };
    expect(changes).toEqual([expect.objectContaining({ action: "create_itinerary", actor: { kind: "ai", label: "Test client" } })]);
  });

  it("answers a domain error as a structured tool error", async () => {
    const res = await client.callTool({ name: "get_itinerary", arguments: { itineraryId: "nope" } });
    expect(res.isError).toBe(true);
    expect(json(res)).toMatchObject({ error: { code: "not_found" } });
  });

  it("lists the three flows as prompts and renders them with a tripId", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(["brief_interview", "generate_options", "mix_options"]);
    for (const p of prompts) expect(p.arguments![0]).toEqual(expect.objectContaining({ name: "tripId", required: true }));
    expect(prompts[2]!.arguments).toEqual([
      expect.objectContaining({ name: "tripId", required: true }),
      expect.objectContaining({ name: "request", required: false }),
    ]);

    for (const name of ["brief_interview", "generate_options", "mix_options"]) {
      const res = await client.getPrompt({ name, arguments: { tripId: "trip-123" } });
      expect(res.messages).toHaveLength(1);
      const content = res.messages[0]!.content as { type: string; text: string };
      expect(res.messages[0]!.role).toBe("user");
      expect(content.type).toBe("text");
      expect(content.text).toContain('tripId "trip-123"');
    }
  });

  it("passes mix_options its optional request", async () => {
    const res = await client.getPrompt({ name: "mix_options", arguments: { tripId: "trip-123", request: "Coast and Wales" } });
    expect((res.messages[0]!.content as { text: string }).text).toContain('"""\nCoast and Wales\n"""');
  });

  it("uses a stop's place by reference through MCP: the SDK accepts copyFromStopId or placeId without placeName", async () => {
    const trip = json(await client.callTool({ name: "create_trip", arguments: { title: "Copy over MCP" } })) as { trip: { id: string } };
    const source = json(
      await client.callTool({
        name: "create_itinerary",
        arguments: { tripId: trip.trip.id, name: "Source", theme: "", stops: [{ placeName: "Bath", lat: 51.38106, lon: -2.35901, nights: 2, description: "Baths." }] },
      }),
    ) as { itinerary: { stops: Array<{ id: string }> } };
    const res = await client.callTool({
      name: "create_itinerary",
      arguments: { tripId: trip.trip.id, name: "Copy", theme: "", stops: [{ copyFromStopId: source.itinerary.stops[0]!.id, nights: 3 }] },
    });
    expect(res.isError).toBeFalsy();
    const copy = json(res) as { itinerary: { stops: Array<{ id: string; placeId: string; placeName: string; nights: number; description: string }> } };
    expect(copy.itinerary.stops).toEqual([
      expect.objectContaining({ placeName: "Bath", nights: 3, description: "Baths." }),
    ]);
    expect(copy.itinerary.stops[0]!.id).not.toBe(source.itinerary.stops[0]!.id);

    // The same place again, by its id; then starred over MCP.
    const placeId = copy.itinerary.stops[0]!.placeId;
    const again = await client.callTool({
      name: "create_itinerary",
      arguments: { tripId: trip.trip.id, name: "Again", theme: "", stops: [{ placeId, nights: 1 }] },
    });
    expect(again.isError).toBeFalsy();
    const starred = json(await client.callTool({ name: "update_place", arguments: { placeId, starred: true } })) as {
      place: { starred: boolean; usedIn: unknown[] };
    };
    expect(starred.place).toMatchObject({ starred: true, usedIn: [expect.anything(), expect.anything(), expect.anything()] });

    const both = await client.callTool({
      name: "add_stop",
      arguments: { itineraryId: "x", placeName: "York", copyFromStopId: "y", nights: 1 },
    });
    expect(both.isError).toBe(true);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { TOOLS } from "@there-and-back/core";
import { createTestServices, type TestServices } from "@there-and-back/core/testing";
import { buildApp, createAppServices } from "./app.js";
import { loadConfig } from "./config.js";

/**
 * The real tool registry over REST, on the real services with a fresh test
 * database and the fake geo services: no network. The fake legs are
 * straight lines times 1.3 at 80 km/h, so the figures below are stable.
 */
const TOKEN = "test-token";
const headers = { authorization: `Bearer ${TOKEN}`, "x-actor": "Anna" };

const GHENT = { name: "Ghent", lat: 51.05434, lon: 3.71742 };
const DOVER = { placeName: "Dover", lat: 51.12598, lon: 1.31257 };
const LONDON = { placeName: "London", lat: 51.50735, lon: -0.12776 };
const BATH = { placeName: "Bath", lat: 51.38106, lon: -2.35901 };

interface Crossing { kind: "ferry" | "train"; name: string | null; distanceKm: number; durationMinutes: number }
interface Leg {
  index: number;
  fromStopId: string | null;
  toStopId: string | null;
  distanceKm: number | null;
  durationMinutes: number | null;
  crossings: Crossing[] | null;
  drivingDistanceKm: number | null;
  drivingMinutes: number | null;
  geometry: string | null;
}
interface Stop { id: string; placeName: string; nights: number; arrivalDate: string | null; departureDate: string | null; ideas: { id: string; title: string }[] }
interface Itinerary {
  id: string;
  name: string;
  chosen: boolean;
  copiedFromId: string | null;
  stops: Stop[];
  summary: {
    totalNights: number;
    endDate: string | null;
    legs: Leg[];
    totalDistanceKm: number | null;
    totalDurationMinutes: number | null;
    totalDrivingDistanceKm: number | null;
    totalDrivingMinutes: number | null;
    totalCrossingDistanceKm: number | null;
    totalCrossingMinutes: number | null;
    crossingsCount: number | null;
    longestLeg: { index: number; durationMinutes: number; drivingMinutes: number | null } | null;
    bookAhead: { stopId: string; title: string }[];
  };
  violations: { code: string; severity: string; legIndex?: number }[];
}

describe("the real registry over REST", () => {
  let app: FastifyInstance;
  let t: TestServices;

  beforeAll(async () => {
    t = await createTestServices();
    app = await buildApp({ config: { ...loadConfig({}), authToken: TOKEN, isProduction: true }, services: t.services });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await t.cleanup();
  });

  const call = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
    const res = await app.inject({ method, url: `/api${url}`, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };
  const ok = async <T = Record<string, unknown>>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
    const res = await call(method, url, payload);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as T;
  };

  it("walks a trip from brief to undo", async () => {
    // Create the trip, then fill in the brief.
    const created = await ok<{ changeId: string; trip: { id: string } }>("POST", "/trips", { title: "UK summer 2027" });
    const tripId = created.trip.id;
    const brief = await ok<{ trip: Record<string, unknown> }>("PATCH", `/trips/${tripId}`, {
      origin: GHENT,
      totalNights: 5,
      maxDriveHoursPerLeg: 3,
      startDate: "2027-07-01",
    });
    expect(brief.trip).toMatchObject({
      origin: { name: "Ghent", lat: 51.05434, lon: 3.71742 },
      totalNights: 5,
      maxDriveHoursPerLeg: 3,
      startDate: "2027-07-01",
    });

    // Ghent to Dover crosses the Channel: a ferry of 50 km and 90 minutes.
    t.legs.setCrossings(
      { lat: GHENT.lat, lon: GHENT.lon },
      { lat: DOVER.lat, lon: DOVER.lon },
      [{ kind: "ferry", distanceMeters: 50_000, durationSeconds: 5400, name: "Calais - Dover" }],
    );

    // One itinerary with three stops; the coordinates are given, so nothing is geocoded.
    const first = await ok<{ itinerary: Itinerary }>("POST", `/trips/${tripId}/itineraries`, {
      name: "South coast and west",
      theme: "Short drives, two cities.",
      stops: [
        { ...DOVER, nights: 1, reason: "Off the ferry." },
        { ...LONDON, nights: 2, reason: "Museums." },
        { ...BATH, nights: 2, reason: "Baths and Georgian streets." },
      ],
    });
    const itineraryId = first.itinerary.id;
    expect(t.geocoder.queries).toEqual([]);

    // Read it back: dates, summary and violations, all derived.
    const it1 = await ok<Itinerary>("GET", `/itineraries/${itineraryId}`);
    expect(it1.stops.map((s) => [s.placeName, s.arrivalDate, s.departureDate])).toEqual([
      ["Dover", "2027-07-01", "2027-07-02"],
      ["London", "2027-07-02", "2027-07-04"],
      ["Bath", "2027-07-04", "2027-07-06"],
    ]);
    const { summary } = it1;
    expect(summary.totalNights).toBe(5);
    expect(summary.endDate).toBe("2027-07-06");
    // Origin → 3 stops → origin: four legs, the first and last with a null stop id.
    expect(summary.legs).toHaveLength(4);
    expect(summary.legs[0]).toMatchObject({ fromStopId: null, toStopId: it1.stops[0]!.id });
    expect(summary.legs[3]).toMatchObject({ fromStopId: it1.stops[2]!.id, toStopId: null });
    for (const leg of summary.legs) {
      expect(leg.distanceKm).toBeGreaterThan(0);
      expect(leg.durationMinutes).toBeGreaterThan(0);
      expect(leg.geometry).toBeNull(); // only with includeGeometry
    }
    expect(summary.totalDistanceKm).toBeCloseTo(summary.legs.reduce((a, l) => a + l.distanceKm!, 0), 0);
    // The ferry is a crossing, apart from the driving; the other legs are all driving.
    expect(summary.legs[0]!.crossings).toEqual([{ kind: "ferry", name: "Calais - Dover", distanceKm: 50, durationMinutes: 90 }]);
    expect(summary.legs[0]!.drivingMinutes).toBe(summary.legs[0]!.durationMinutes! - 90);
    expect(summary.legs[0]!.drivingDistanceKm).toBeCloseTo(summary.legs[0]!.distanceKm! - 50, 5);
    for (const leg of summary.legs.slice(1)) {
      expect(leg).toMatchObject({ crossings: [], drivingMinutes: leg.durationMinutes, drivingDistanceKm: leg.distanceKm });
    }
    expect(summary).toMatchObject({ crossingsCount: 1, totalCrossingDistanceKm: 50, totalCrossingMinutes: 90 });
    expect(summary.totalDrivingMinutes! + summary.totalCrossingMinutes!).toBe(summary.totalDurationMinutes);
    expect(summary.longestLeg).toMatchObject({ index: 3, drivingMinutes: summary.legs[3]!.drivingMinutes });
    // Bath back to Ghent is the long one, well over three hours.
    expect(summary.longestLeg?.index).toBe(3);
    expect(it1.violations).toEqual([expect.objectContaining({ code: "leg_too_long", severity: "error", legIndex: 3 })]);

    // Copy, then move Bath from the original into the copy; the stop keeps its id.
    const copy = await ok<{ itinerary: Itinerary }>("POST", `/itineraries/${itineraryId}/copy`, { name: "Bath first" });
    expect(copy.itinerary).toMatchObject({ name: "Bath first", copiedFromId: itineraryId, chosen: false });
    expect(copy.itinerary.stops.map((s) => s.placeName)).toEqual(["Dover", "London", "Bath"]);
    const bath = it1.stops[2]!;
    const moved = await ok<{ itinerary: Itinerary; fromItinerary: Itinerary }>("POST", `/stops/${bath.id}/move`, {
      toItineraryId: copy.itinerary.id,
      position: 0,
    });
    expect(moved.itinerary.stops.map((s) => s.placeName)).toEqual(["Bath", "Dover", "London", "Bath"]);
    expect(moved.itinerary.stops[0]!.id).toBe(bath.id);
    expect(moved.fromItinerary.stops.map((s) => s.placeName)).toEqual(["Dover", "London"]);
    expect(moved.fromItinerary.violations).toContainEqual(expect.objectContaining({ code: "nights_total_mismatch" }));

    // Choose the copy, bodyless POST included.
    const chosen = await app.inject({
      method: "POST",
      url: `/api/itineraries/${copy.itinerary.id}/choose`,
      headers: { ...headers, "content-type": "application/json" },
    });
    expect(chosen.statusCode).toBe(200);
    expect((chosen.json() as { itinerary: Itinerary }).itinerary.chosen).toBe(true);

    // An idea to book ahead shows up in the summary.
    const idea = await ok<{ ideaId: string; itinerary: Itinerary }>("POST", `/stops/${bath.id}/ideas`, {
      title: "Thermae Bath Spa",
      bookAhead: true,
      link: "https://www.thermaebathspa.com/",
    });
    expect(idea.itinerary.summary.bookAhead).toEqual([expect.objectContaining({ stopId: bath.id, title: "Thermae Bath Spa" })]);

    // The change log, newest first, by the person named in X-Actor.
    const { changes } = await ok<{ changes: { id: string; action: string; actor: unknown; undone: boolean }[] }>(
      "GET",
      `/trips/${tripId}/changes`,
    );
    expect(changes.map((c) => c.action)).toEqual([
      "add_idea",
      "choose_itinerary",
      "move_stop",
      "copy_itinerary",
      "create_itinerary",
      "update_brief",
      "create_trip",
    ]);
    expect(changes[0]!.actor).toEqual({ kind: "person", label: "Anna" });

    // Undo takes the idea away again, with the stop's id unchanged.
    const undo = await ok<{ undone: { action: string }; itineraries: Itinerary[] }>("POST", `/trips/${tripId}/undo`);
    expect(undo.undone.action).toBe("add_idea");
    const after = await ok<Itinerary>("GET", `/itineraries/${copy.itinerary.id}`);
    expect(after.stops[0]).toMatchObject({ id: bath.id, ideas: [] });
    expect(after.summary.bookAhead).toEqual([]);
    const again = await ok<{ changes: { undone: boolean }[] }>("GET", `/trips/${tripId}/changes`);
    expect(again.changes[0]!.undone).toBe(true);
  });

  it("parses query-string inputs of GET tools", async () => {
    const { trip } = await ok<{ trip: { id: string } }>("POST", "/trips", { title: "Query", origin: GHENT });
    const { itinerary } = await ok<{ itinerary: Itinerary }>("POST", `/trips/${trip.id}/itineraries`, {
      name: "One",
      theme: "",
      stops: [{ ...DOVER, nights: 2, reason: "" }],
    });
    for (let i = 0; i < 6; i++) await ok("PATCH", `/trips/${trip.id}`, { brief: `edit ${i}` });

    // includeGeometry=true (a string) turns geometry on; "false" leaves it off.
    const withGeometry = await ok<Itinerary>("GET", `/itineraries/${itinerary.id}?includeGeometry=true`);
    expect(withGeometry.summary.legs.every((l) => typeof l.geometry === "string" && l.geometry.length > 0)).toBe(true);
    const without = await ok<Itinerary>("GET", `/itineraries/${itinerary.id}?includeGeometry=false`);
    expect(without.summary.legs.every((l) => l.geometry === null)).toBe(true);
    expect((await call("GET", `/itineraries/${itinerary.id}?includeGeometry=yes`)).status).toBe(400);

    // detail=full gives each itinerary in the get_itinerary shape.
    const full = await ok<{ itineraries: Itinerary[] }>("GET", `/trips/${trip.id}/itineraries?detail=full`);
    expect(full.itineraries[0]).toHaveProperty("summary.legs");
    const compact = await ok<{ itineraries: Record<string, unknown>[] }>("GET", `/trips/${trip.id}/itineraries`);
    expect(compact.itineraries[0]).not.toHaveProperty("summary");

    // limit=5 (a string) is a number to the tool.
    const limited = await ok<{ changes: unknown[] }>("GET", `/trips/${trip.id}/changes?limit=5`);
    expect(limited.changes).toHaveLength(5);
    expect((await call("GET", `/trips/${trip.id}/changes?limit=abc`)).status).toBe(400);

    // find_place: a query string with a number in it.
    const found = await ok<{ places: unknown[] }>("GET", "/places?query=St%20Ives&limit=1");
    expect(found.places).toHaveLength(1);
  });

  it("answers domain errors with their status", async () => {
    expect((await call("GET", "/itineraries/nope")).status).toBe(404);
    expect((await call("POST", "/trips", { title: "" })).status).toBe(400);
  });
});

/** Every JSON schema in the document that is an empty object, by path. */
function emptySchemas(value: unknown, path: string, out: string[]): string[] {
  if (Array.isArray(value)) {
    value.forEach((v, i) => emptySchemas(v, `${path}[${i}]`, out));
  } else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      const here = `${path}.${key}`;
      const isSchemaSlot = key === "schema" || key === "items" || path.endsWith(".properties");
      if (isSchemaSlot && v && typeof v === "object" && Object.keys(v).length === 0) out.push(here);
      emptySchemas(v, here, out);
    }
  }
  return out;
}

const NON_TOOL_OPERATIONS = ["trip_events", "assistant_status", "chat", "delete_conversation"];

describe("the OpenAPI document of the real registry", () => {
  let app: FastifyInstance;
  let doc: { paths: Record<string, Record<string, Record<string, unknown>>> };

  beforeAll(async () => {
    // The production wiring (core's TOOLS and FLOWS by default, services from
    // an empty env). Building it touches neither the database nor the network.
    app = await buildApp({ config: { ...loadConfig({}), isProduction: true }, services: createAppServices({}).services });
    doc = (await app.inject({ method: "GET", url: "/docs/json" })).json();
  });

  afterAll(async () => {
    await app.close();
  });

  const operations = () =>
    Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, op]) => ({ path, method, op: op as Record<string, unknown> })),
    );
  const operation = (id: string) => operations().find((o) => o.op.operationId === id)!.op;

  it("lists all 22 tools, one operation each", () => {
    const ids = operations().map((o) => o.op.operationId).filter(Boolean);
    // 21 from stage 1, plus web_search (stage 2).
    expect(TOOLS).toHaveLength(22);
    expect(ids).toContain("web_search");
    // Plus the live and assistant routes, which are not tools.
    expect(ids.sort()).toEqual([...TOOLS.map((t) => t.name), ...NON_TOOL_OPERATIONS].sort());
  });

  it("documents the assistant endpoints and mentions both streams", () => {
    expect(doc.paths["/api/assistant"]!.get).toMatchObject({ operationId: "assistant_status" });
    expect(doc.paths["/api/chat/{conversationId}"]!.delete).toMatchObject({ operationId: "delete_conversation" });
    const chat = doc.paths["/api/trips/{tripId}/chat"]!.post!;
    expect(chat.description).toMatch(/text\/event-stream/);
    expect(chat.requestBody).toBeDefined();
    expect(doc.paths["/api/events"]!.get!.description).toMatch(/text\/event-stream/);
  });

  it("has no empty property schemas", () => {
    expect(emptySchemas(doc.paths, "paths", [])).toEqual([]);
  });

  it("renders the query helpers as their real types", () => {
    const param = (id: string, name: string) =>
      (operation(id).parameters as { name: string; in: string; schema: Record<string, unknown> }[]).find((p) => p.name === name);
    expect(param("get_itinerary", "includeGeometry")).toMatchObject({ in: "query", schema: { type: "boolean" } });
    expect(param("list_changes", "limit")).toMatchObject({ in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } });
    expect(param("find_place", "limit")).toMatchObject({ in: "query", schema: { type: "integer", maximum: 10 } });
    expect(param("list_itineraries", "detail")).toMatchObject({ in: "query", schema: { enum: ["compact", "full"] } });
    expect(param("get_itinerary", "itineraryId")).toMatchObject({ in: "path", required: true });
  });

  it("describes request bodies with their nested shapes", () => {
    const body = (operation("create_itinerary").requestBody as { content: Record<string, { schema: Record<string, unknown> }> })
      .content["application/json"]!.schema as { properties: Record<string, { type: string; items?: { properties: Record<string, unknown>; required?: string[] } }> };
    expect(body.properties).not.toHaveProperty("tripId"); // a path param
    expect(body.properties.stops!.type).toBe("array");
    // A stop is a new place or a copy: both optional, checked by core.
    expect(body.properties.stops!.items!.required ?? []).toEqual([]);
    expect(body.properties.stops!.items!.properties.placeName).toMatchObject({ type: "string", minLength: 1 });
    expect(body.properties.stops!.items!.properties.copyFromStopId).toMatchObject({ type: "string", minLength: 1 });
    expect(body.properties.stops!.items!.properties.nights).toMatchObject({ type: "integer", minimum: 1 });
  });

  it("documents add_stop's two ways to give a stop", () => {
    const body = (operation("add_stop").requestBody as { content: Record<string, { schema: Record<string, unknown> }> })
      .content["application/json"]!.schema as { properties: Record<string, { type: string; description?: string }>; required?: string[] };
    expect(body.required ?? []).toEqual([]);
    expect(body.properties.placeName).toMatchObject({ type: "string" });
    expect(body.properties.copyFromStopId).toMatchObject({ type: "string", description: expect.stringMatching(/^Instead of placeName/) });
  });
});

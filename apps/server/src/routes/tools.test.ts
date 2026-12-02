import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import Fastify, { type FastifyInstance } from "fastify";
import { authPlugin } from "../plugins/auth.js";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { NO_SERVICES, fakeTools } from "../test-tools.js";
import { actorFromHeader, registerToolRoutes } from "./tools.js";

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };

describe("tool routes", () => {
  let app: FastifyInstance;
  const { tools, calls } = fakeTools();

  beforeAll(async () => {
    app = await buildApp({
      config: { ...loadConfig({}), authToken: TOKEN, isProduction: true },
      tools,
      services: NO_SERVICES,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  it("serves a GET without input", async () => {
    const res = await app.inject({ method: "GET", url: "/api/trips", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ tool: "list_trips", input: {} });
  });

  it("passes path and query params to the tool, validated by zod alone", async () => {
    const res = await app.inject({ method: "GET", url: "/api/trips/t1/changes?limit=5", headers: auth });
    expect(res.statusCode).toBe(200);
    // "5" arrived as a string and zod's coerce made it a number.
    expect(res.json()).toEqual({ tool: "list_changes", input: { tripId: "t1", limit: 5 } });
  });

  it("answers 400 from zod for a query value it refuses", async () => {
    const res = await app.inject({ method: "GET", url: "/api/trips/t1/changes?limit=500", headers: auth });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: "invalid_input", details: expect.any(Array) } });
  });

  it("merges a path param with the JSON body", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/itineraries/i1/stops",
      headers: auth,
      payload: { placeName: "York", nights: 2 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ tool: "add_stop", input: { itineraryId: "i1", placeName: "York", nights: 2 } });
  });

  it("lets the path param win over a body key of the same name", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/itineraries/i1/stops",
      headers: auth,
      payload: { itineraryId: "other", placeName: "York", nights: 2 },
    });
    expect(res.json()).toMatchObject({ input: { itineraryId: "i1" } });
  });

  it("does not let Fastify coerce a body value zod would refuse", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/itineraries/i1/stops",
      headers: auth,
      payload: { placeName: "York", nights: "2" },
    });
    expect(res.statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it("accepts a POST with an empty body, with or without a JSON content type", async () => {
    const bare = await app.inject({ method: "POST", url: "/api/itineraries/i1/choose", headers: auth });
    expect(bare.statusCode).toBe(200);
    expect(bare.json()).toEqual({ tool: "choose_itinerary", input: { itineraryId: "i1" } });
    const typed = await app.inject({
      method: "POST",
      url: "/api/itineraries/i1/choose",
      headers: { ...auth, "content-type": "application/json" },
      payload: "",
    });
    expect(typed.statusCode).toBe(200);
  });

  it("refuses a JSON body that is not an object", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/itineraries/i1/stops",
      headers: auth,
      payload: [1, 2],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: "invalid_input" } });
  });

  it("serves PATCH and DELETE", async () => {
    const patch = await app.inject({ method: "PATCH", url: "/api/stops/s1", headers: auth, payload: { nights: 3 } });
    expect(patch.json()).toEqual({ tool: "update_stop", input: { stopId: "s1", nights: 3 } });
    const del = await app.inject({ method: "DELETE", url: "/api/stops/s1", headers: auth });
    expect(del.json()).toEqual({ tool: "remove_stop", input: { stopId: "s1" } });
  });

  it.each([
    ["invalid_input", 400],
    ["not_found", 404],
    ["conflict", 409],
    ["unavailable", 503],
  ])("maps %s to %i", async (code, status) => {
    const res = await app.inject({ method: "GET", url: `/api/fail?code=${code}`, headers: auth });
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({
      error: { code, message: `Failed with ${code}.`, ...(code === "conflict" ? { details: { changeId: "c1" } } : {}) },
    });
  });

  it("maps an unexpected error to 500 with a generic message", async () => {
    const res = await app.inject({ method: "GET", url: "/api/fail?code=crash", headers: auth });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: { code: "internal", message: "Something went wrong while running fail." } });
  });

  it("needs the token", async () => {
    const res = await app.inject({ method: "GET", url: "/api/trips" });
    expect(res.statusCode).toBe(401);
    const post = await app.inject({ method: "POST", url: "/api/itineraries/i1/choose" });
    expect(post.statusCode).toBe(401);
    expect(calls).toEqual([]);
  });

  it("runs as a person named by X-Actor, or 'Someone'", async () => {
    await app.inject({ method: "DELETE", url: "/api/stops/s1", headers: { ...auth, "x-actor": "  Geert  " } });
    await app.inject({ method: "DELETE", url: "/api/stops/s2", headers: auth });
    expect(calls.map((c) => c.actor)).toEqual([
      { kind: "person", label: "Geert" },
      { kind: "person", label: "Someone" },
    ]);
  });

  it("lists every tool in the OpenAPI document with its parameters and body", async () => {
    const res = await app.inject({ method: "GET", url: "/docs/json" });
    expect(res.statusCode).toBe(200);
    const doc = res.json() as {
      paths: Record<string, Record<string, {
        operationId: string;
        summary: string;
        description: string;
        tags: string[];
        security: unknown;
        parameters?: { name: string; in: string; required?: boolean }[];
        requestBody?: { content: Record<string, { schema: { properties: Record<string, unknown>; required?: string[] } }> };
      }>>;
    };
    const ops = Object.values(doc.paths).flatMap((p) => Object.values(p));
    for (const tool of tools) {
      expect(ops.map((o) => o.operationId)).toContain(tool.name);
    }

    const changes = doc.paths["/api/trips/{tripId}/changes"]!.get!;
    expect(changes).toMatchObject({
      operationId: "list_changes",
      summary: "List changes",
      description: "Lists the changes of a trip, newest first.",
      tags: ["trips"],
      security: [{ bearerAuth: [] }],
    });
    expect(changes.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "tripId", in: "path", required: true }),
        expect.objectContaining({ name: "limit", in: "query", required: false }),
      ]),
    );

    const addStop = doc.paths["/api/itineraries/{itineraryId}/stops"]!.post!;
    expect(addStop.tags).toEqual(["itineraries"]);
    expect(addStop.parameters).toEqual([expect.objectContaining({ name: "itineraryId", in: "path" })]);
    const body = addStop.requestBody!.content["application/json"]!.schema;
    expect(Object.keys(body.properties)).toEqual(["placeName", "nights"]);
    expect(body.required).toEqual(["placeName", "nights"]);
  });
});

describe("actorFromHeader", () => {
  it("cleans the label up and caps it at 40 characters", () => {
    expect(actorFromHeader("a\u0007b")).toEqual({ kind: "person", label: "ab" });
    expect(actorFromHeader("x".repeat(60)).label).toHaveLength(40);
    expect(actorFromHeader(["Anna", "Ben"]).label).toBe("Anna");
    expect(actorFromHeader("   ").label).toBe("Someone");
  });
});

describe("buildApp with an empty registry", () => {
  it("serves only health and an MCP endpoint with no tools", async () => {
    const app = await buildApp({ config: { ...loadConfig({}), isProduction: true }, tools: [], services: NO_SERVICES });
    expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/trips" })).statusCode).toBe(404);
    await app.close();
  });
});

describe("an unexpected tool error", () => {
  it("is logged with the tool name and the error, while the client gets the generic answer", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const app = Fastify({ logger: { level: "error", stream } });
    await app.register(authPlugin, { token: TOKEN });
    await app.register((api) => registerToolRoutes(api, { tools: fakeTools().tools, services: NO_SERVICES }), { prefix: "/api" });
    const res = await app.inject({ method: "GET", url: "/api/fail?code=crash", headers: auth });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("database exploded");
    const logged = lines.map((l) => JSON.parse(l) as { tool?: string; msg: string; err?: { message: string; stack: string } });
    expect(logged).toContainEqual(
      expect.objectContaining({ tool: "fail", msg: "tool failed", err: expect.objectContaining({ message: "database exploded" }) }),
    );
    await app.close();
  });
});

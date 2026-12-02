import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { authPlugin } from "../plugins/auth.js";
import { NO_SERVICES, fakeTools } from "../test-tools.js";
import { clientLabel, mcpRoutes } from "./mcp.js";

/**
 * The MCP server at /api/mcp, driven with plain JSON-RPC over `app.inject`,
 * on the fake tools: no socket, no network.
 */
const TOKEN = "test-token";
const PROTOCOL = "2025-06-18";
const HEADERS = {
  authorization: `Bearer ${TOKEN}`,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

const initialize = (name = "Claude Desktop") => ({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name, version: "0" } },
});

describe("/api/mcp", () => {
  let app: FastifyInstance;
  const { tools, calls } = fakeTools();

  beforeAll(async () => {
    app = await buildApp({
      config: { ...loadConfig({}), authToken: TOKEN, isProduction: true },
      tools,
      services: NO_SERVICES,
      prompts: [
        {
          name: "brief_interview",
          title: "Brief interview",
          description: "Asks about the trip.",
          arguments: [{ name: "tripId", description: "The trip.", required: true }],
          render: (args) => `Interview for ${args.tripId}.`,
        },
      ],
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: "/api/mcp", headers: { ...HEADERS, ...headers }, payload: JSON.stringify(body) });

  /** Initializes a session the way a client does and returns its id. */
  async function open(name?: string): Promise<string> {
    const res = await post(initialize(name));
    expect(res.statusCode).toBe(200);
    const id = res.headers["mcp-session-id"];
    expect(typeof id).toBe("string");
    const initialized = await post(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { "mcp-session-id": id as string, "mcp-protocol-version": PROTOCOL },
    );
    expect(initialized.statusCode).toBe(202);
    return id as string;
  }

  const rpc = (id: string, n: number, method: string, params?: unknown) =>
    post({ jsonrpc: "2.0", id: n, method, ...(params ? { params } : {}) }, {
      "mcp-session-id": id,
      "mcp-protocol-version": PROTOCOL,
    });

  it("initializes in plain JSON and gives a session id", async () => {
    const res = await post(initialize());
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.headers["mcp-session-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.json()).toMatchObject({ result: { serverInfo: { name: "there-and-back" } } });
  });

  it("lists the tools with their input schemas and calls one", async () => {
    const id = await open();
    const list = await rpc(id, 2, "tools/list");
    expect(list.statusCode).toBe(200);
    const listed = (list.json() as { result: { tools: { name: string; inputSchema: { properties?: object } }[] } }).result.tools;
    expect(listed.map((t) => t.name)).toEqual(tools.map((t) => t.name));
    expect(listed.find((t) => t.name === "add_stop")!.inputSchema.properties).toHaveProperty("placeName");

    const call = await rpc(id, 3, "tools/call", { name: "add_stop", arguments: { itineraryId: "i1", placeName: "York", nights: 2 } });
    const result = (call.json() as { result: { content: { text: string }[]; isError?: boolean } }).result;
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      tool: "add_stop",
      input: { itineraryId: "i1", placeName: "York", nights: 2 },
    });
  });

  it("answers a failing tool with isError and the structured error", async () => {
    const id = await open();
    const call = await rpc(id, 2, "tools/call", { name: "fail", arguments: { code: "conflict" } });
    const result = (call.json() as { result: { content: { text: string }[]; isError?: boolean } }).result;
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      error: { code: "conflict", message: "Failed with conflict.", details: { changeId: "c1" } },
    });
  });

  it("labels the session's changes with the client's name", async () => {
    const id = await open("  Claude\u0007 Desktop  ");
    await rpc(id, 2, "tools/call", { name: "remove_stop", arguments: { stopId: "s1" } });
    expect(calls.map((c) => c.actor)).toEqual([{ kind: "ai", label: "Claude Desktop" }]);
  });

  it("serves the prompts", async () => {
    const id = await open();
    const list = await rpc(id, 2, "prompts/list");
    expect((list.json() as { result: { prompts: { name: string }[] } }).result.prompts.map((p) => p.name)).toEqual([
      "brief_interview",
    ]);
    const got = await rpc(id, 3, "prompts/get", { name: "brief_interview", arguments: { tripId: "t1" } });
    expect((got.json() as { result: { messages: unknown[] } }).result.messages).toEqual([
      { role: "user", content: { type: "text", text: "Interview for t1." } },
    ]);
  });

  it("needs the token", async () => {
    expect((await post(initialize(), { authorization: "" })).statusCode).toBe(401);
    expect((await post(initialize(), { authorization: "Bearer wrong" })).statusCode).toBe(401);
  });

  it("refuses any request that carries an Origin", async () => {
    expect((await post(initialize(), { origin: "https://evil.example" })).statusCode).toBe(403);
    expect((await post(initialize(), { origin: "http://localhost:3000" })).statusCode).toBe(403);
  });

  it("refuses a request before initialize, and the GET stream", async () => {
    expect((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).statusCode).toBe(400);
    const stream = await app.inject({ method: "GET", url: "/api/mcp", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(stream.statusCode).toBe(405);
  });

  it("answers 404 for an unknown session", async () => {
    const res = await rpc("00000000-0000-0000-0000-000000000000", 2, "tools/list");
    expect(res.statusCode).toBe(404);
  });

  it("ends a session on DELETE", async () => {
    const id = await open();
    const del = await app.inject({
      method: "DELETE",
      url: "/api/mcp",
      headers: { authorization: `Bearer ${TOKEN}`, "mcp-session-id": id },
    });
    expect(del.statusCode).toBe(200);
    expect((await rpc(id, 2, "tools/list")).statusCode).toBe(404);
    const again = await app.inject({
      method: "DELETE",
      url: "/api/mcp",
      headers: { authorization: `Bearer ${TOKEN}`, "mcp-session-id": id },
    });
    expect(again.statusCode).toBe(404);
  });

  it("stays out of the OpenAPI document", async () => {
    const doc = (await app.inject({ method: "GET", url: "/docs/json" })).json() as { paths: Record<string, unknown> };
    expect(doc.paths).not.toHaveProperty("/api/mcp");
  });
});

describe("/api/mcp sessions are limited", () => {
  it("a new session past the cap closes the one idle the longest", async () => {
    // buildApp uses the default cap of 20, so this mounts the route directly.
    const app = Fastify();
    await app.register(authPlugin, { token: TOKEN });
    await app.register((api) => mcpRoutes(api, { tools: fakeTools().tools, services: NO_SERVICES, maxSessions: 2 }), {
      prefix: "/api",
    });
    const init = (name: string) =>
      app.inject({ method: "POST", url: "/api/mcp", headers: HEADERS, payload: initialize(name) });
    const ids: string[] = [];
    for (const name of ["a", "b", "c"]) {
      ids.push((await init(name)).headers["mcp-session-id"] as string);
      await new Promise((r) => setTimeout(r, 2));
    }
    const list = (id: string) =>
      app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: { ...HEADERS, "mcp-session-id": id, "mcp-protocol-version": PROTOCOL },
        payload: { jsonrpc: "2.0", id: 2, method: "tools/list" },
      });
    expect((await list(ids[0]!)).statusCode).toBe(404);
    expect((await list(ids[2]!)).statusCode).toBe(200);
    await app.close();
  });
});

describe("clientLabel", () => {
  it("takes clientInfo.name, cleaned up and capped at 40 characters", () => {
    const body = (name: unknown) => ({ params: { clientInfo: { name } } });
    expect(clientLabel(body(" Cursor "))).toBe("Cursor");
    expect(clientLabel(body("x".repeat(80)))).toHaveLength(40);
    expect(clientLabel(body(""))).toBeUndefined();
    expect(clientLabel(body(42))).toBeUndefined();
    expect(clientLabel({})).toBeUndefined();
  });
});

describe("/api/mcp with an unexpected tool error", () => {
  it("logs it with the tool name and answers a generic internal error", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const app = Fastify({ logger: { level: "error", stream } });
    await app.register(authPlugin, { token: TOKEN });
    await app.register((api) => mcpRoutes(api, { tools: fakeTools().tools, services: NO_SERVICES }), { prefix: "/api" });
    const init = await app.inject({ method: "POST", url: "/api/mcp", headers: HEADERS, payload: initialize() });
    const session = init.headers["mcp-session-id"] as string;
    const res = await app.inject({
      method: "POST",
      url: "/api/mcp",
      headers: { ...HEADERS, "mcp-session-id": session, "mcp-protocol-version": PROTOCOL },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "fail", arguments: { code: "crash" } } },
    });
    const result = (res.json() as { result: { isError: boolean; content: { text: string }[] } }).result;
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).not.toContain("database exploded");
    const logged = lines.map((l) => JSON.parse(l) as { tool?: string; err?: { message: string } });
    expect(logged).toContainEqual(expect.objectContaining({ tool: "fail", err: expect.objectContaining({ message: "database exploded" }) }));
    await app.close();
  });
});

describe("/api/mcp with the app's default prompts", () => {
  it("serves core's three flows, mix_options with its optional request", async () => {
    const app = await buildApp({
      config: { ...loadConfig({}), authToken: TOKEN, isProduction: true },
      tools: fakeTools().tools,
      services: NO_SERVICES,
    });
    try {
      const post = (payload: unknown, headers: Record<string, string> = {}) =>
        app.inject({ method: "POST", url: "/api/mcp", headers: { ...HEADERS, ...headers }, payload: JSON.stringify(payload) });
      const init = await post(initialize());
      const session = { "mcp-session-id": init.headers["mcp-session-id"] as string, "mcp-protocol-version": PROTOCOL };
      await post({ jsonrpc: "2.0", method: "notifications/initialized" }, session);
      const list = await post({ jsonrpc: "2.0", id: 2, method: "prompts/list" }, session);
      const prompts = (list.json() as { result: { prompts: { name: string; arguments: unknown[] }[] } }).result.prompts;
      expect(prompts.map((p) => p.name)).toEqual(["brief_interview", "generate_options", "mix_options"]);
      expect(prompts[2]!.arguments).toEqual([
        expect.objectContaining({ name: "tripId", required: true }),
        expect.objectContaining({ name: "request", required: false }),
      ]);
    } finally {
      await app.close();
    }
  });
});

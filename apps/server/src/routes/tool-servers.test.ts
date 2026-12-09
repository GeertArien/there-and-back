// Settings → Tool servers over HTTP, and the chat using them, with the real
// services on a test database and tool servers on localhost: no network.
// The key a test types must never come back in any response body, nor
// appear in the app's log.
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  ScriptedProvider,
  TOOLS,
  createAiSettings,
  createToolServerSettings,
  fixtureToolServer,
  ukDemoScript,
  type ToolServerSettings,
} from "@there-and-back/core";
import { createTestServices, startFakeToolServer, type FakeToolServer, type TestServices } from "@there-and-back/core/testing";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { SseClient, closeApp, listen, type SseEvent } from "../test-sse.js";

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const SECRET = randomBytes(32).toString("base64");
const KEY = "tsk-route-test-NEVER-RETURNED-0c4a";
const OTHER_KEY = "tsk-route-test-WRONG-55e1";
const AI_KEY = "sk-ant-route-test-NEVER-STORED-77f0";
const GATEWAY_TOOLS = ["search_searxng_web_search", "search_web_url_read"];

let t: TestServices;
let gateway: FakeToolServer;
const apps: FastifyInstance[] = [];
/** Every response body and every log line, from every test. */
const bodies: string[] = [];
const logs: string[] = [];

beforeAll(async () => {
  t = await createTestServices();
  gateway = await startFakeToolServer({ key: KEY, server: () => fixtureToolServer({ style: "gateway" }) });
}, 60_000);

afterAll(async () => {
  await gateway?.close();
  await t?.cleanup();
  const all = [...bodies, ...logs].join("\n");
  expect(bodies.length).toBeGreaterThan(20);
  expect(logs.length).toBeGreaterThan(0);
  expect(all).not.toContain(KEY);
  expect(all).not.toContain(OTHER_KEY);
  expect(all).not.toContain(SECRET);
});

beforeEach(async () => {
  await t.db.prisma.mcpServerConfig.deleteMany();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map(closeApp));
});

async function start(env: NodeJS.ProcessEnv = {}) {
  const toolServers: ToolServerSettings = createToolServerSettings({ prisma: t.db.prisma, env: { SECRETS_KEY: SECRET, ...env } });
  await toolServers.start();
  const app = await buildApp({
    config: { ...loadConfig({}), authToken: TOKEN, isProduction: true },
    services: t.services,
    conversations: t.conversations,
    ai: new ScriptedProvider(ukDemoScript),
    toolServers,
    logStream: { write: (line: string) => void logs.push(line) },
  });
  apps.push(app);
  const call = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown, headers: Record<string, string> = auth) => {
    const res: LightMyRequestResponse = await app.inject({
      method,
      url,
      headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { payload: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    bodies.push(res.body);
    return res;
  };
  return { app, call, toolServers };
}

/** One chat message, read to the end; returns the events and the text. */
async function chat(base: string, tripId: string, message: string) {
  const client = await SseClient.open(`${base}/api/trips/${tripId}/chat`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ message }),
  });
  const events: SseEvent[] = await client.all(15_000);
  client.close();
  bodies.push(JSON.stringify(events));
  const text = events.flatMap((e) => (e.event === "text" ? [e.data.delta as string] : [])).join("");
  const calls = events.flatMap((e) => (e.event === "tool-call" ? [e.data.name as string] : []));
  return { events, text, calls };
}

describe("/api/tool-servers", () => {
  it("needs the bearer token on every route", async () => {
    const { call } = await start();
    for (const [method, url] of [
      ["GET", "/api/tool-servers"],
      ["POST", "/api/tool-servers"],
      ["PATCH", "/api/tool-servers/x"],
      ["DELETE", "/api/tool-servers/x"],
      ["POST", "/api/tool-servers/test"],
    ] as const) {
      const res = await call(method, url, method === "GET" || method === "DELETE" ? undefined : {}, {});
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    expect(await t.db.prisma.mcpServerConfig.count()).toBe(0);
  });

  it("adds a server with a key, tests it, and never answers the key", async () => {
    const { call } = await start();
    const typed = await call("POST", "/api/tool-servers/test", { url: gateway.url, apiKey: KEY });
    expect(typed.json()).toEqual({
      ok: true,
      message: "The server answered and offers 2 tools: search_searxng_web_search, search_web_url_read.",
      tools: GATEWAY_TOOLS,
    });
    expect((await call("POST", "/api/tool-servers/test", { url: gateway.url, apiKey: OTHER_KEY })).json()).toEqual({
      ok: false,
      message: "The tool server refused the key (HTTP 401).",
      tools: [],
    });

    const created = await call("POST", "/api/tool-servers", { name: "Gateway", url: gateway.url, apiKey: KEY });
    expect(created.statusCode).toBe(201);
    const server = created.json();
    expect(server).toMatchObject({ name: "Gateway", url: gateway.url, hasKey: true, enabled: true, keyProblem: null, status: { state: "unknown" } });
    expect(Object.keys(server).sort()).toEqual(["createdAt", "enabled", "hasKey", "id", "keyProblem", "name", "status", "updatedAt", "url", "warning"]);

    // Testing the saved server uses the saved key, on the server; its state shows in the list.
    expect((await call("POST", "/api/tool-servers/test", { serverId: server.id })).json()).toMatchObject({ ok: true, tools: GATEWAY_TOOLS });
    const view = (await call("GET", "/api/tool-servers")).json();
    expect(view).toMatchObject({ secrets: { state: "ok", canSaveKeys: true, notice: null }, builtIn: null });
    expect(view.servers[0].status).toMatchObject({ state: "ok", message: null, tools: GATEWAY_TOOLS });

    expect((await call("PATCH", `/api/tool-servers/${server.id}`, { enabled: false })).json()).toMatchObject({ enabled: false, hasKey: true });
    expect((await call("PATCH", `/api/tool-servers/${server.id}`, { apiKey: null })).json().hasKey).toBe(false);
    expect((await call("DELETE", `/api/tool-servers/${server.id}`)).statusCode).toBe(204);
    expect((await call("DELETE", `/api/tool-servers/${server.id}`)).json()).toEqual({
      error: { code: "not_found", message: "That tool server does not exist (any more)." },
    });
  });

  it("answers refusals in the app's error shape, without echoing a key", async () => {
    const { call } = await start();
    expect((await call("POST", "/api/tool-servers", { name: "x", url: "ftp://gw/mcp", apiKey: KEY })).json()).toEqual({
      error: { code: "invalid_input", message: "The address must start with http:// or https://." },
    });
    // Unknown fields are dropped (the app's Ajv setting), never stored.
    const unknownField = await call("POST", "/api/tool-servers", { name: "x", url: gateway.url, extra: 1 });
    expect(unknownField.statusCode).toBe(201);
    expect(unknownField.json()).not.toHaveProperty("extra");
    expect((await call("POST", "/api/tool-servers", { name: "X", url: gateway.url })).json().error.code).toBe("conflict");
    expect((await call("POST", "/api/tool-servers", { url: gateway.url, apiKey: KEY })).statusCode).toBe(400);
    const notJson = await call("POST", "/api/tool-servers", `{"apiKey":"${KEY}",`);
    expect(notJson.statusCode).toBe(400);
    expect(notJson.body).toContain("not valid JSON");
  });

  it("refuses a redirect from the tool server", async () => {
    const { call } = await start();
    const elsewhere = await startFakeToolServer({ server: () => fixtureToolServer() });
    const redirecting = await startFakeToolServer({ redirectTo: elsewhere.url, server: () => fixtureToolServer() });
    try {
      expect((await call("POST", "/api/tool-servers/test", { url: redirecting.url, apiKey: KEY })).json()).toEqual({
        ok: false,
        message: "The tool server answered with a redirect; it is refused so the key does not go to another address.",
        tools: [],
      });
      expect(elsewhere.requests).toEqual([]);
    } finally {
      await Promise.all([elsewhere.close(), redirecting.close()]);
    }
  });

  it("is in the OpenAPI document, behind the bearer token", async () => {
    const { call } = await start();
    const doc = (await call("GET", "/docs/json", undefined, {})).json();
    for (const path of ["/api/tool-servers", "/api/tool-servers/{id}", "/api/tool-servers/test"]) {
      expect(doc.paths[path], path).toBeDefined();
      for (const op of Object.values(doc.paths[path]) as { security?: unknown }[]) expect(op.security).toEqual([{ bearerAuth: [] }]);
    }
  });
});

describe("remote tools stay the assistant's", () => {
  it("are not in REST, the OpenAPI document or /api/mcp, while the assistant has them", async () => {
    const { app, call, toolServers } = await start({ AI_PROVIDER: "scripted" });
    await call("POST", "/api/tool-servers", { name: "Gateway", url: gateway.url, apiKey: KEY });
    const session = toolServers.live.session();
    const offered = (await session.tools({ reserved: new Set(TOOLS.map((tool) => tool.name)) })).map((s) => s.name);
    await session.close();
    const remote = [...GATEWAY_TOOLS, "web_search"];
    expect(offered).toEqual(remote);

    // REST: no route for them (web_search's old GET /search is gone too).
    expect((await call("GET", "/api/search?query=Bath")).statusCode).toBe(404);
    // OpenAPI: no operation, and no path, names them.
    const doc = (await call("GET", "/docs/json", undefined, {})).json();
    const ids = Object.values(doc.paths as Record<string, Record<string, { operationId?: string }>>).flatMap((m) => Object.values(m).map((op) => op.operationId));
    for (const name of remote) {
      expect(ids).not.toContain(name);
      expect(JSON.stringify(Object.keys(doc.paths))).not.toContain(name);
    }
    // /api/mcp lists exactly the registry.
    const base = await listen(app);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), { requestInit: { headers: auth } }));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
      for (const name of remote) expect(tools.map((tool) => tool.name)).not.toContain(name);
    } finally {
      await client.close();
    }
  });
});

describe("the chat follows Settings → Tool servers", () => {
  it("uses a server added over REST at once, goes on without it when it is down, and drops it when removed", async () => {
    const { app, call } = await start();
    const base = await listen(app);
    const actor = { kind: "person" as const, label: "Test" };
    const tripId = (await t.services.trips.create(actor, { title: "Tool server trip" })).trip.id;
    await t.services.places.create(actor, { tripId, name: "York" });

    // No server yet: no search, and the assistant says so.
    const before = await chat(base, tripId, "ideas for York");
    expect(before.calls).toEqual(["get_trip"]);
    expect(before.text).toBe("No web search tool is available right now, so I cannot look up ideas for York.");

    // Added in Settings: the next message uses its tools, no restart.
    const local = await startFakeToolServer({ key: KEY, server: () => fixtureToolServer({ style: "gateway" }) });
    const id = (await call("POST", "/api/tool-servers", { name: "Gateway", url: local.url, apiKey: KEY })).json().id as string;
    const used = await chat(base, tripId, "ideas for York");
    expect(used.calls).toEqual(["get_trip", "search_searxng_web_search", "search_web_url_read", "add_idea", "add_idea"]);
    expect(used.text).toMatch(/I added two ideas to York/);
    expect(used.events.filter((e) => e.event === "change")).toHaveLength(2);
    const york = (await t.services.places.list(tripId)).find((p) => p.name === "York")!;
    expect((await t.services.places.get(york.id)).ideas[0]).toMatchObject({ title: "York Minster", link: "https://yorkminster.org/" });

    // The conversation is stored (decision 58), tool results included, and
    // nothing of the keys is in it: neither the tool server's nor an AI
    // provider's saved in Settings → AI, nor the secret they are sealed with.
    const aiSettings = createAiSettings({ prisma: t.db.prisma, env: { SECRETS_KEY: SECRET, AI_PROVIDER: "scripted" } });
    await aiSettings.service.addProvider({ name: "Hosted", kind: "anthropic", apiKey: AI_KEY });
    await chat(base, tripId, "ideas for York");
    const rows = JSON.stringify([await t.db.prisma.conversation.findMany(), await t.db.prisma.conversationMessage.findMany()]);
    expect(rows).toContain("search_searxng_web_search");
    expect(rows).toContain("yorkminster.org");
    for (const secret of [KEY, SECRET, AI_KEY]) expect(rows).not.toContain(secret);

    // The server goes down: the chat still answers, without its tools.
    await local.close();
    await call("PATCH", `/api/tool-servers/${id}`, { name: "Gateway (down)" });
    const down = await chat(base, tripId, "ideas for York");
    expect(down.events.at(-1)).toMatchObject({ event: "done", data: { reason: "end" } });
    expect(down.text).toBe("No web search tool is available right now, so I cannot look up ideas for York.");
    const view = (await call("GET", "/api/tool-servers")).json();
    expect(view.servers[0].status.state).toBe("unreachable");
    expect(view.servers[0].status.message).toMatch(/^Could not reach the tool server at 127\.0\.0\.1:\d+/);
    expect(logs.some((l) => l.includes('tool server \\"Gateway (down)\\" is unreachable'))).toBe(true);

    // Removed: gone from the next message too.
    await call("DELETE", `/api/tool-servers/${id}`);
    expect((await chat(base, tripId, "ideas for York")).calls).toEqual(["get_trip"]);
  });
});

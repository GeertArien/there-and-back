// Settings → AI over HTTP, with the real service on a test database and a
// fake OpenAI-compatible endpoint: no network. The key a test types must
// never come back in any response body.
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createAiSettings, type AiSettings, type FetchFn } from "@there-and-back/core";
import { createTestServices, fakeAiEndpoint, type TestServices } from "@there-and-back/core/testing";
import { buildApp, createAppServices } from "../app.js";
import { loadConfig } from "../config.js";
import { SseClient, closeApp, listen } from "../test-sse.js";

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const SECRET = randomBytes(32).toString("base64");
const KEY = "sk-route-test-NEVER-RETURNED-91ac";
const OTHER_KEY = "sk-route-test-REPLACEMENT-77de";
const GATEWAY = "https://gateway.test/v1";

let t: TestServices;
const apps: FastifyInstance[] = [];
/** Every response body any test received. */
const bodies: string[] = [];

beforeAll(async () => {
  t = await createTestServices();
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
  const all = bodies.join("\n");
  expect(bodies.length).toBeGreaterThan(20);
  expect(all).not.toContain(KEY);
  expect(all).not.toContain(OTHER_KEY);
  expect(all).not.toContain(SECRET);
});

beforeEach(async () => {
  await t.db.prisma.aiAssistantSetting.deleteMany();
  await t.db.prisma.aiProviderConfig.deleteMany();
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map(closeApp));
});

async function start(options: { env?: NodeJS.ProcessEnv; fetch?: FetchFn } = {}) {
  const endpoint = fakeAiEndpoint({ key: KEY, models: ["llama3.2", "qwen3:14b"], reply: "Hello from the gateway" });
  const aiSettings: AiSettings = createAiSettings({
    prisma: t.db.prisma,
    env: { SECRETS_KEY: SECRET, ...options.env },
    fetch: options.fetch ?? endpoint.fetch,
  });
  await aiSettings.start();
  const app = await buildApp({
    config: { ...loadConfig({}), authToken: TOKEN, isProduction: true },
    services: t.services,
    conversations: t.conversations,
    aiSettings,
  });
  apps.push(app);
  const call = async (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown, headers = auth) => {
    const res: LightMyRequestResponse = await app.inject({
      method,
      url,
      headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { payload: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    bodies.push(res.body);
    return res;
  };
  return { app, call, endpoint, aiSettings };
}

describe("/api/ai-settings", () => {
  it("needs the bearer token on every route", async () => {
    const { call } = await start();
    const routes = [
      ["GET", "/api/ai-settings"],
      ["POST", "/api/ai-settings/providers"],
      ["PATCH", "/api/ai-settings/providers/x"],
      ["DELETE", "/api/ai-settings/providers/x"],
      ["PUT", "/api/ai-settings/assistant"],
      ["POST", "/api/ai-settings/test"],
      ["POST", "/api/ai-settings/models"],
    ] as const;
    for (const [method, url] of routes) {
      const res = await call(method, url, method === "GET" || method === "DELETE" ? undefined : {}, {} as typeof auth);
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    expect(await t.db.prisma.aiProviderConfig.count()).toBe(0);
  });

  it("adds, lists, replaces and removes a key without ever answering it", async () => {
    const { call } = await start();
    const created = await call("POST", "/api/ai-settings/providers", { name: "Gateway", kind: "openai-compatible", baseUrl: `${GATEWAY}/`, apiKey: KEY });
    expect(created.statusCode).toBe(201);
    const provider = created.json();
    expect(provider).toMatchObject({ name: "Gateway", kind: "openai-compatible", baseUrl: GATEWAY, hasKey: true, keyProblem: null });
    expect(Object.keys(provider).sort()).toEqual(["baseUrl", "createdAt", "hasKey", "id", "keyProblem", "kind", "name", "updatedAt", "warning"]);

    const view = (await call("GET", "/api/ai-settings")).json();
    expect(view.secrets).toEqual({ state: "ok", canSaveKeys: true, notice: null });
    expect(view.providers).toHaveLength(1);
    expect(view.override).toBeNull();
    expect(view.suggestions.anthropicModels[0]).toBe("claude-opus-5-5");

    // Renaming keeps the key; a new one replaces it; null removes it.
    expect((await call("PATCH", `/api/ai-settings/providers/${provider.id}`, { name: "Gateway 2" })).json().hasKey).toBe(true);
    expect((await call("PATCH", `/api/ai-settings/providers/${provider.id}`, { apiKey: OTHER_KEY })).json().hasKey).toBe(true);
    expect((await call("PATCH", `/api/ai-settings/providers/${provider.id}`, { apiKey: null })).json().hasKey).toBe(false);

    const row = await t.db.prisma.aiProviderConfig.findUniqueOrThrow({ where: { id: provider.id } });
    expect(row.apiKey).toBeNull();

    expect((await call("DELETE", `/api/ai-settings/providers/${provider.id}`)).statusCode).toBe(204);
    expect((await call("DELETE", `/api/ai-settings/providers/${provider.id}`)).json()).toEqual({
      error: { code: "not_found", message: "That provider does not exist (any more)." },
    });
  });

  it("answers refusals in the app's error shape, without echoing a key", async () => {
    const { call } = await start();
    const badKind = await call("POST", "/api/ai-settings/providers", { name: "x", kind: "gemini", apiKey: KEY });
    expect(badKind.statusCode).toBe(400);
    expect(badKind.json().error.code).toBe("invalid_input");
    const noName = await call("POST", "/api/ai-settings/providers", { kind: "anthropic", apiKey: KEY });
    expect(noName.json().error).toMatchObject({ code: "invalid_input", message: expect.stringMatching(/name/) });
    const badUrl = await call("POST", "/api/ai-settings/providers", { name: "x", kind: "openai-compatible", baseUrl: "file:///etc", apiKey: KEY });
    expect(badUrl.json()).toEqual({ error: { code: "invalid_input", message: "The address must start with http:// or https://." } });
    const notJson = await call("POST", "/api/ai-settings/providers", `{"apiKey":"${KEY}",`);
    expect(notJson.statusCode).toBe(400);
    expect(notJson.body).toContain("not valid JSON");
  });

  it("refuses to save a key without SECRETS_KEY, and still saves a provider without one", async () => {
    const { call } = await start({ env: { SECRETS_KEY: "" } });
    const view = (await call("GET", "/api/ai-settings")).json();
    expect(view.secrets).toMatchObject({ state: "missing", canSaveKeys: false });
    expect(view.secrets.notice).toMatch(/Keys cannot be saved/);
    const refused = await call("POST", "/api/ai-settings/providers", { name: "Anthropic", kind: "anthropic", apiKey: KEY });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.message).toMatch(/no SECRETS_KEY/);
    const local = await call("POST", "/api/ai-settings/providers", { name: "Ollama", kind: "openai-compatible", baseUrl: "http://localhost:11434/v1" });
    expect(local.statusCode).toBe(201);
    expect(local.json().hasKey).toBe(false);
  });

  it("tests saved and just-typed settings with one small call, and lists models", async () => {
    const { call, endpoint } = await start();
    const typed = await call("POST", "/api/ai-settings/test", { kind: "openai-compatible", baseUrl: GATEWAY, apiKey: KEY, model: "llama3.2" });
    expect(typed.json()).toEqual({ ok: true, message: "The provider answered with llama3.2." });
    const wrong = await call("POST", "/api/ai-settings/test", { kind: "openai-compatible", baseUrl: GATEWAY, apiKey: OTHER_KEY, model: "llama3.2" });
    expect(wrong.json()).toEqual({ ok: false, message: "The provider refused the key (HTTP 401)." });

    const id = (await call("POST", "/api/ai-settings/providers", { name: "Gateway", kind: "openai-compatible", baseUrl: GATEWAY, apiKey: KEY })).json().id;
    expect((await call("POST", "/api/ai-settings/test", { providerId: id })).json()).toEqual({
      ok: true,
      message: "The provider answered and lists 2 models.",
    });
    expect((await call("POST", "/api/ai-settings/models", { providerId: id })).json()).toEqual({ models: ["llama3.2", "qwen3:14b"], source: "provider" });
    expect(endpoint.calls.at(-1)?.authorization).toBe(`Bearer ${KEY}`);
    expect((await call("POST", "/api/ai-settings/models", { kind: "anthropic" })).json().source).toBe("suggestions");
  });

  it("is in the OpenAPI document, behind the bearer token", async () => {
    const { call } = await start();
    const doc = (await call("GET", "/docs/json", undefined, {} as typeof auth)).json();
    for (const path of ["/api/ai-settings", "/api/ai-settings/providers", "/api/ai-settings/providers/{id}", "/api/ai-settings/assistant", "/api/ai-settings/test", "/api/ai-settings/models"]) {
      expect(doc.paths[path], path).toBeDefined();
      for (const op of Object.values(doc.paths[path]) as { security?: unknown }[]) expect(op.security).toEqual([{ bearerAuth: [] }]);
    }
  });
});

describe("the chat follows Settings → AI", () => {
  it("picks up a newly chosen provider on the next request, without a restart", async () => {
    const { app, call } = await start();
    const base = await listen(app);
    const tripId = (await t.services.trips.create({ kind: "person", label: "Test" }, { title: "Settings trip" })).trip.id;

    expect((await call("GET", "/api/assistant")).json()).toMatchObject({ available: false, provider: null });
    const off = await call("POST", `/api/trips/${tripId}/chat`, { message: "Hi" });
    expect(off.statusCode).toBe(503);
    expect(off.json().error.message).toMatch(/Settings → AI/);

    const id = (await call("POST", "/api/ai-settings/providers", { name: "Gateway", kind: "openai-compatible", baseUrl: GATEWAY, apiKey: KEY })).json().id;
    const chosen = await call("PUT", "/api/ai-settings/assistant", { providerId: id, model: "llama3.2" });
    expect(chosen.json().status).toEqual({ available: true, message: "The assistant uses Gateway / llama3.2." });
    expect((await call("GET", "/api/assistant")).json()).toMatchObject({ available: true, provider: "openai-compatible" });

    const client = await SseClient.open(`${base}/api/trips/${tripId}/chat`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ message: "Hi" }),
    });
    const events = await client.all();
    client.close();
    bodies.push(JSON.stringify(events));
    const text = events.flatMap((e) => (e.event === "text" ? [e.data.delta as string] : [])).join("");
    expect(text).toBe("Hello from the gateway");

    // Removing it turns the assistant off, again without a restart.
    await call("DELETE", `/api/ai-settings/providers/${id}`);
    expect((await call("GET", "/api/assistant")).json()).toMatchObject({ available: false });
    expect((await call("GET", "/api/ai-settings")).json().assistant).toBeNull();
  });

  it("AI_PROVIDER=scripted wins and is shown read-only", async () => {
    const { call } = await start({ env: { AI_PROVIDER: "scripted" } });
    expect((await call("GET", "/api/assistant")).json()).toMatchObject({ available: true, provider: "scripted" });
    const view = (await call("GET", "/api/ai-settings")).json();
    expect(view.override).toMatchObject({ provider: "scripted" });
    expect(view.override.message).toMatch(/AI_PROVIDER=scripted/);
    expect(view.status).toEqual({ available: true, message: "The assistant runs the built-in demo script." });
  });
});

describe("start-up", () => {
  it("warns once when a removed AI_* variable is set, by name only", async () => {
    const wiring = createAppServices(
      { AI_PROVIDER: "anthropic", AI_API_KEY: KEY, AI_MODEL: "claude-opus-5-5", SECRETS_KEY: SECRET },
      { prisma: t.db.prisma },
    );
    const { warnings, info } = await wiring.ai.start();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toBe(
      "AI_PROVIDER, AI_API_KEY, AI_MODEL are set but no longer read: AI is configured in the app under Settings → AI. Remove them from the environment (only AI_PROVIDER=scripted, the demo for tests, is still read).",
    );
    expect(info).toMatch(/^ai: off/);
    expect(JSON.stringify({ warnings, info })).not.toContain(KEY);
    expect(wiring.ai.assistant.current()).toBeNull();
  });
});

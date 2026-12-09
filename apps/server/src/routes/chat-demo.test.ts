// The scripted UK demo through the real HTTP chat endpoint, on fixture
// geocoding, recorded fixture routes and the built-in fixture tool server
// (in process): what the browser tests in CI run against (AI_PROVIDER=scripted).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  CachedLegService,
  FixtureGeocoder,
  FixtureRouting,
  InMemoryLegCacheRepository,
  ScriptedProvider,
  loadGeoFixture,
  createToolServerSettings,
  ukDemoScript,
} from "@there-and-back/core";
import { createTestServices, type TestServices } from "@there-and-back/core/testing";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { SseClient, closeApp, listen, type SseEvent } from "../test-sse.js";

const TOKEN = "test-token";
const json = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

let t: TestServices;
let app: FastifyInstance;
let base: string;
let tripId: string;

beforeAll(async () => {
  const fixture = loadGeoFixture();
  t = await createTestServices({
    geocoder: new FixtureGeocoder(fixture),
    legs: new CachedLegService(new FixtureRouting(fixture), new InMemoryLegCacheRepository()),
  });
  // AI_PROVIDER=scripted adds the built-in fixture tool server, as on the browser tests' server.
  const toolServers = createToolServerSettings({ prisma: t.db.prisma, env: { AI_PROVIDER: "scripted" } });
  await toolServers.start();
  app = await buildApp({
    config: { ...loadConfig({}), authToken: TOKEN, isProduction: true },
    services: t.services,
    conversations: t.conversations,
    ai: new ScriptedProvider(ukDemoScript),
    toolServers,
  });
  base = await listen(app);
  tripId = (await t.services.trips.create({ kind: "person", label: "Test" }, { title: "UK summer" })).trip.id;
}, 60_000);

afterAll(async () => {
  if (app) await closeApp(app);
  await t?.cleanup();
});

let conversationId: string | undefined;

/** One chat request, read to its end; the conversation carries on. */
async function say(body: { message?: string; flow?: string }) {
  const client = await SseClient.open(`${base}/api/trips/${tripId}/chat`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ ...body, ...(conversationId ? { conversationId } : {}) }),
  });
  expect(client.response.status).toBe(200);
  const events: SseEvent[] = await client.all(10_000);
  const id = events[0]!.data.conversationId as string;
  if (conversationId) expect(id).toBe(conversationId);
  conversationId = id;
  expect(events.filter((e) => e.event === "tool-result" && !e.data.ok)).toEqual([]);
  expect(events.at(-1)).toEqual({ event: "done", data: { reason: "end" } });
  return {
    events,
    text: events.flatMap((e) => (e.event === "text" ? [e.data.delta as string] : [])).join(""),
    calls: events.flatMap((e) => (e.event === "tool-call" ? [e.data.name as string] : [])),
    changes: events.filter((e) => e.event === "change").map((e) => e.data as { changeId: string; summary: string }),
  };
}

describe("the UK demo over HTTP", () => {
  it("runs the brief interview: three answers, then the brief is saved", async () => {
    const first = await say({ flow: "brief_interview" });
    expect(first.calls).toEqual(["get_trip"]);
    expect(first.text).toMatch(/nights per stop/);

    expect((await say({ message: "Two or three nights, three in cities." })).text).toMatch(/longest drive/);
    expect((await say({ message: "Four and a half hours at most." })).text).toMatch(/not want to miss/);
    const last = await say({ message: "Bath, York and the Highlands." });
    expect(last.calls).toEqual(["update_brief"]);
    expect(last.changes).toHaveLength(1);
    expect(last.text).toMatch(/Antwerp/);

    expect(await t.services.trips.get(tripId)).toMatchObject({
      totalNights: 21,
      maxDriveHoursPerLeg: 4.5,
      paceRules: "Two or three nights, three in cities.",
      origin: { name: "Antwerp" },
    });
  });

  it("generates four itineraries, each with a change event", async () => {
    const { calls, changes, text } = await say({ flow: "generate_options" });
    expect(calls.filter((c) => c === "create_itinerary")).toHaveLength(4);
    expect(changes).toHaveLength(4);
    expect(text).toMatch(/Here are 4 options/);

    const itineraries = await t.services.itineraries.list(tripId, "compact");
    expect(itineraries).toHaveLength(4);
    const logged = await t.services.changes.list(tripId, 4);
    expect(changes.map((c) => c.changeId).sort()).toEqual(logged.map((c) => c.id).sort());
  });

  it("mixes two options: one question, then one new itinerary and one change event", async () => {
    const before = await t.services.itineraries.list(tripId, "full");
    const question = await say({ flow: "mix_options" });
    expect(question.calls).toEqual(["get_trip"]);
    expect(question.text).toMatch(/Which two shall I mix/);

    const { calls, changes, text } = await say({ message: "The coast from Southern Coasts and Wales from Wales and the Marches." });
    expect(calls).toEqual(["get_itinerary", "get_itinerary", "create_itinerary"]);
    expect(changes.map((c) => c.summary)).toEqual(['Created "Coast and Wales" with 11 stops']);
    expect(text).toMatch(/Coast and Wales/);

    const after = await t.services.itineraries.list(tripId, "full");
    expect(after).toHaveLength(5);
    for (const it of before) expect(after.find((a) => a.id === it.id)).toEqual(it);
    const mix = after.find((it) => it.name === "Coast and Wales")!;
    expect(mix.summary.totalNights).toBe(21);
    expect(mix.violations.filter((v) => v.severity === "error")).toEqual([]);
  });
});

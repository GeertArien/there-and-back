// The scripted UK demo end to end through the agent loop, with the real
// services on fixture geocoding, recorded fixture routes and fixture search:
// exactly what the browser tests in CI run against.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAssistant, type AssistantEvent } from "../assistant/agent.js";
import { assistantPrompt, flowMessage } from "../assistant/prompt.js";
import { FixtureGeocoder, FixtureRouting, loadGeoFixture } from "../geo/fixture.js";
import { InMemoryLegCacheRepository } from "../geo/leg-cache.js";
import { CachedLegService } from "../geo/leg-service.js";
import { roundPoint } from "../geo/math.js";
import { FixtureSearch } from "../search/fixture.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import type { AgentMessage } from "./provider.js";
import { ScriptedProvider } from "./scripted-provider.js";
import { UK_DEMO_ITINERARIES, ukDemoScript } from "./uk-demo-script.js";

const fixture = loadGeoFixture();
let t: TestServices;
let tripId: string;
const mainProvider = new ScriptedProvider(ukDemoScript);
const mainHistory: AgentMessage[] = [];

beforeAll(async () => {
  t = await createTestServices({
    geocoder: new FixtureGeocoder(fixture),
    legs: new CachedLegService(new FixtureRouting(fixture), new InMemoryLegCacheRepository()),
    search: new FixtureSearch(),
  });
  tripId = (await t.services.trips.create({ kind: "person", label: "Test" }, { title: "UK summer" })).trip.id;
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

interface Conversation {
  tripId: string;
  history: AgentMessage[];
  provider: ScriptedProvider;
}

/** One user message through the loop; the conversation (by default the main one) carries on. */
async function say(content: string, conversation?: Conversation) {
  const { tripId: trip, history, provider } = conversation ?? { tripId, history: mainHistory, provider: mainProvider };
  history.push({ role: "user", content });
  const { system, tail } = assistantPrompt({ today: "2026-12-02", trip: { id: trip, title: "UK summer" } });
  const events: AssistantEvent[] = [];
  for await (const event of runAssistant({ provider, services: t.services }, { system, systemTail: tail, history: [...history] })) {
    events.push(event);
    if (event.type === "message") history.push(event.message);
  }
  const text = events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");
  const calls = events.flatMap((e) => (e.type === "tool-call" ? [e.name] : []));
  const failed = events.filter((e) => e.type === "tool-result" && !e.ok);
  expect(failed, JSON.stringify(failed)).toEqual([]);
  expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
  return { events, text, calls };
}

describe("the UK demo itineraries", () => {
  it("only use recorded routes, every leg under 4.5 hours, 21 nights each", () => {
    const antwerp = fixture.places.find((p) => p.query === "Antwerp")!.results[0]!;
    const routes = new Map<string, { durationSeconds: number } | null>(
      fixture.routes.map((r) => {
        const a = roundPoint(r.from);
        const b = roundPoint(r.to);
        return [`${a.lat},${a.lon}|${b.lat},${b.lon}`, r.result] as const;
      }),
    );
    expect(new Set(UK_DEMO_ITINERARIES.map((it) => it.name)).size).toBe(4);
    for (const it of UK_DEMO_ITINERARIES) {
      expect(it.stops.reduce((n, s) => n + s.nights, 0), it.name).toBe(21);
      const points = [antwerp, ...it.stops, antwerp].map((p) => roundPoint(p));
      for (let i = 0; i + 1 < points.length; i++) {
        const key = `${points[i]!.lat},${points[i]!.lon}|${points[i + 1]!.lat},${points[i + 1]!.lon}`;
        const route = routes.get(key);
        expect(route, `${it.name}: leg ${i} is not a recorded route`).toBeTruthy();
        expect(route!.durationSeconds, `${it.name}: leg ${i}`).toBeLessThan(4.5 * 3600);
      }
    }
  });
});

describe("ukDemoScript through runAssistant", () => {
  it("runs the brief interview: get_trip, three questions one at a time, then saves the brief", async () => {
    const first = await say(flowMessage("brief_interview", tripId));
    expect(first.calls).toEqual(["get_trip"]);
    expect(first.text).toMatch(/nights per stop/);
    expect(first.text.match(/\?/g)).toHaveLength(1);

    const second = await say("Two or three nights, three in cities.");
    expect(second.calls).toEqual([]);
    expect(second.text).toMatch(/longest drive/);

    const third = await say("Four and a half hours at most.");
    expect(third.text).toMatch(/not want to miss/);

    const last = await say("Bath, York and the Highlands.");
    expect(last.calls).toEqual(["update_brief"]);
    expect(last.events.some((e) => e.type === "change")).toBe(true);
    expect(last.text).toMatch(/Antwerp/);

    const trip = await t.services.trips.get(tripId);
    expect(trip).toMatchObject({
      totalNights: 21,
      maxDriveHoursPerLeg: 4.5,
      transportMode: "car",
      paceRules: "Two or three nights, three in cities.",
      origin: { name: "Antwerp", lat: 51.22111, lon: 4.39971 },
    });
    expect(trip.interests.length).toBeGreaterThan(0);
    expect(trip.brief).toContain("Bath, York and the Highlands.");
  });

  it("generates four itineraries with no error violations, checks them and compares them", async () => {
    const { calls, text, events } = await say(flowMessage("generate_options", tripId));
    expect(calls).toEqual([
      "get_trip",
      ...Array<string>(4).fill("create_itinerary"),
      ...Array<string>(4).fill("get_itinerary"),
    ]);
    expect(events.filter((e) => e.type === "change")).toHaveLength(4);
    // No tool result was cut short: the script reads them whole.
    const toolMessages = mainHistory.filter((m) => m.role === "tool");
    expect(toolMessages.some((m) => m.content.startsWith('{"truncated"'))).toBe(false);

    const itineraries = await t.services.itineraries.list(tripId, "full");
    expect(itineraries).toHaveLength(4);
    for (const it of itineraries) {
      expect(it.summary.totalNights, it.name).toBe(21);
      expect(it.violations.filter((v) => v.severity === "error"), it.name).toEqual([]);
      expect(it.summary.longestLeg!.durationMinutes).toBeLessThanOrEqual(270);
      expect(text).toContain(it.name);
    }
    expect(text).toMatch(/km/);
    expect(text).toMatch(/Which one/);
  });

  it("adds two ideas with links for \"ideas for Bath\", one to book ahead", async () => {
    const { calls, text } = await say("Can you find some ideas for Bath?");
    expect(calls).toEqual(["get_trip", "get_itinerary", "web_search", "add_idea", "add_idea"]);
    expect(text).toMatch(/two ideas to Bath/);

    const itineraries = await t.services.itineraries.list(tripId, "full");
    const bath = itineraries.flatMap((it) => it.stops).find((s) => s.placeName === "Bath")!;
    expect(bath.ideas).toHaveLength(2);
    for (const idea of bath.ideas) expect(idea.link).toMatch(/^https:\/\//);
    expect(bath.ideas.filter((i) => i.bookAhead)).toHaveLength(1);
    expect(bath.ideas.find((i) => i.bookAhead)!.title).toBe("The Roman Baths, Bath");
  });

  it("answers anything else with a short text", async () => {
    const { calls, text } = await say("What is the weather like?");
    expect(calls).toEqual([]);
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThan(200);
  });

  it("is deterministic: the same conversation gives the same turns", () => {
    const request = mainProvider.requests[3]!;
    expect(ukDemoScript(request)).toEqual(ukDemoScript(request));
  });
});

describe("ukDemoScript after the brief interview", () => {
  /** A new trip and conversation, through the interview up to the offer to generate options. */
  async function interviewed(): Promise<Conversation> {
    const trip = (await t.services.trips.create({ kind: "person", label: "Test" }, { title: "UK summer" })).trip.id;
    const conversation = { tripId: trip, history: [], provider: new ScriptedProvider(ukDemoScript) };
    await say(flowMessage("brief_interview", trip), conversation);
    await say("Two or three nights.", conversation);
    await say("Four hours.", conversation);
    const offer = await say("Bath.", conversation);
    expect(offer.text).toMatch(/Shall I generate a few itinerary options\?$/);
    return conversation;
  }

  it.each(["Yes please", "yes", "Sure, go ahead.", "Generate options"])('takes "%s" as yes: it generates the options', async (reply) => {
    const conversation = await interviewed();
    const { calls, text } = await say(reply, conversation);
    expect(calls).toEqual([
      "get_trip",
      ...Array<string>(4).fill("create_itinerary"),
      ...Array<string>(4).fill("get_itinerary"),
    ]);
    expect(text).toMatch(/Here are 4 options/);
    expect(await t.services.itineraries.list(conversation.tripId, "compact")).toHaveLength(4);
  });

  it("does nothing for any other reply, and a later yes is not taken as one", async () => {
    const conversation = await interviewed();
    const no = await say("No, not yet.", conversation);
    expect(no.calls).toEqual([]);
    const late = await say("Yes", conversation);
    expect(late.calls).toEqual([]);
    expect(await t.services.itineraries.list(conversation.tripId, "compact")).toHaveLength(0);
  });
});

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
import { UK_DEMO_ITINERARIES, UK_DEMO_MIX, ukDemoScript } from "./uk-demo-script.js";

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
  /** Every leg of the loop from Antwerp through these stops is a recorded route under 4.5 hours. */
  function expectRecordedLoop(name: string, stops: Array<{ lat: number; lon: number }>) {
    const antwerp = fixture.places.find((p) => p.query === "Antwerp")!.results[0]!;
    const routes = new Map<string, { durationSeconds: number } | null>(
      fixture.routes.map((r) => {
        const a = roundPoint(r.from);
        const b = roundPoint(r.to);
        return [`${a.lat},${a.lon}|${b.lat},${b.lon}`, r.result] as const;
      }),
    );
    const points = [antwerp, ...stops, antwerp].map((p) => roundPoint(p));
    for (let i = 0; i + 1 < points.length; i++) {
      const key = `${points[i]!.lat},${points[i]!.lon}|${points[i + 1]!.lat},${points[i + 1]!.lon}`;
      const route = routes.get(key);
      expect(route, `${name}: leg ${i} is not a recorded route`).toBeTruthy();
      expect(route!.durationSeconds, `${name}: leg ${i}`).toBeLessThan(4.5 * 3600);
    }
  }

  it("only use recorded routes, every leg under 4.5 hours, 21 nights each", () => {
    expect(new Set(UK_DEMO_ITINERARIES.map((it) => it.name)).size).toBe(4);
    for (const it of UK_DEMO_ITINERARIES) {
      expect(it.stops.reduce((n, s) => n + s.nights, 0), it.name).toBe(21);
      expectRecordedLoop(it.name, it.stops);
    }
  });

  it("the mix takes every stop from one of its two sources, 21 nights, on recorded routes under 4.5 hours", () => {
    expect(UK_DEMO_MIX.stops.reduce((n, s) => n + s.nights, 0)).toBe(21);
    const stops = UK_DEMO_MIX.stops.map((want) => {
      expect(UK_DEMO_MIX.sources).toContain(want.from);
      const source = UK_DEMO_ITINERARIES.find((it) => it.name === want.from)!;
      const stop = source.stops.find((s) => s.placeName === want.placeName);
      expect(stop, `${want.placeName} in ${want.from}`).toBeTruthy();
      return stop!;
    });
    expect(new Set(stops.map((s) => s.placeName)).size).toBe(stops.length);
    expectRecordedLoop(UK_DEMO_MIX.name, stops);
    // Both sources really contribute.
    for (const source of UK_DEMO_MIX.sources) expect(UK_DEMO_MIX.stops.filter((s) => s.from === source).length).toBeGreaterThan(2);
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
      expect(it.summary.longestLeg!.drivingMinutes).toBeLessThanOrEqual(270);
      // Every loop crosses the Channel twice by the tunnel, and the fixture knows
      // it (a loop through Dartmouth also takes the Dart ferry).
      const trains = it.summary.legs.flatMap((l) => l.crossings ?? []).filter((c) => c.kind === "train");
      expect(trains.map((c) => c.name), it.name).toEqual(["Le Shuttle", "Le Shuttle"]);
      expect(it.summary.crossingsCount, it.name).toBeGreaterThanOrEqual(2);
      expect(it.summary.totalDrivingMinutes! + it.summary.totalCrossingMinutes!).toBe(it.summary.totalDurationMinutes);
      expect(text).toContain(it.name);
    }
    expect(text).toMatch(/km/);
    expect(text).toMatch(/Which one/);
  });

  it("made one place per town, shared by the itineraries that go there", async () => {
    const itineraries = await t.services.itineraries.list(tripId, "full");
    const places = await t.services.places.list(tripId);
    const names = new Set(itineraries.flatMap((it) => it.stops.map((s) => s.placeName)));
    expect(places.map((p) => p.name).sort()).toEqual([...names].sort());
    const canterbury = places.find((p) => p.name === "Canterbury")!;
    expect(canterbury.usedIn).toHaveLength(4);
    // The description came from where the place first appeared.
    expect(canterbury.description).toBe("An easy first drive from the tunnel, with the cathedral and the old walled centre.");
  });

  it("adds two ideas with links to the place for \"ideas for Bath\", one to book ahead", async () => {
    const { calls, text } = await say("Can you find some ideas for Bath?");
    expect(calls).toEqual(["get_trip", "web_search", "add_idea", "add_idea"]);
    expect(text).toMatch(/two ideas to Bath, in every itinerary that goes there/);

    const bath = (await t.services.places.list(tripId)).find((p) => p.name === "Bath")!;
    const { ideas } = await t.services.places.get(bath.id);
    expect(ideas).toHaveLength(2);
    for (const idea of ideas) expect(idea.link).toMatch(/^https:\/\//);
    expect(ideas.filter((i) => i.bookAhead)).toHaveLength(1);
    expect(ideas.find((i) => i.bookAhead)!.title).toBe("The Roman Baths, Bath");
    const itineraries = await t.services.itineraries.list(tripId, "full");
    for (const stop of itineraries.flatMap((it) => it.stops).filter((s) => s.placeId === bath.id)) {
      expect(stop.ideas).toEqual(ideas);
    }
  });

  it('stars a place for "star Bath", and comments on it for "comment on Bath: …"', async () => {
    const star = await say("Star Bath");
    expect(star.calls).toEqual(["get_trip", "update_place"]);
    expect(star.text).toBe("Starred Bath.");
    expect(star.events.filter((e) => e.type === "change").map((e) => e.type === "change" && e.summary)).toEqual(["Starred Bath"]);

    const comment = await say("comment on Bath: Book the Roman Baths for the morning.");
    expect(comment.calls).toEqual(["get_trip", "add_place_comment"]);
    expect(comment.text).toBe("I added your comment to Bath.");
    expect(comment.events.filter((e) => e.type === "change").map((e) => e.type === "change" && e.summary)).toEqual([
      "Assistant commented on Bath",
    ]);

    const bath = (await t.services.places.list(tripId)).find((p) => p.name === "Bath")!;
    const detail = await t.services.places.get(bath.id);
    expect(detail).toMatchObject({ starred: true, comments: [{ author: { kind: "ai", label: "Assistant" }, text: "Book the Roman Baths for the morning." }] });

    const unstar = await say("unstar bath.");
    expect(unstar.text).toBe("Bath is no longer starred.");
    expect((await t.services.places.get(bath.id)).starred).toBe(false);
    expect((await say("Star Atlantis")).text).toBe("This trip has no place called Atlantis yet.");
    await say("Star Bath");
  });

  it("mixes two options: asks one question, then builds Coast and Wales from copies and leaves the sources alone", async () => {
    const before = await t.services.itineraries.list(tripId, "full");
    const sources = UK_DEMO_MIX.sources.map((name) => before.find((it) => it.name === name)!);
    const placesBefore = (await t.services.places.list(tripId)).length;

    const question = await say(flowMessage("mix_options", tripId));
    expect(question.calls).toEqual(["get_trip"]);
    expect(question.text.match(/\?/g)).toHaveLength(1);
    for (const it of before) expect(question.text).toContain(it.name);

    const { calls, text, events } = await say("The coast from Southern Coasts and Wales from Wales and the Marches, please.");
    expect(calls).toEqual(["get_itinerary", "get_itinerary", "create_itinerary"]);
    expect(events.filter((e) => e.type === "change").map((e) => e.type === "change" && e.summary)).toEqual([
      `Created "Coast and Wales" with ${UK_DEMO_MIX.stops.length} stops`,
    ]);

    // Built only from copies of the two sources' stops.
    const createArgs = mainHistory
      .flatMap((m) => (m.role === "assistant" ? m.toolCalls : []))
      .filter((c) => c.name === "create_itinerary")
      .at(-1)!.args as { stops: Array<Record<string, unknown>> };
    const sourceStopIds = new Set(sources.flatMap((it) => it.stops.map((s) => s.id)));
    for (const stop of createArgs.stops) {
      expect(stop).not.toHaveProperty("placeName");
      expect(sourceStopIds.has(stop.copyFromStopId as string)).toBe(true);
    }

    const after = await t.services.itineraries.list(tripId, "full");
    expect(after).toHaveLength(before.length + 1);
    const mix = after.find((it) => it.name === "Coast and Wales")!;
    expect(mix.stops.map((s) => [s.placeName, s.nights])).toEqual(UK_DEMO_MIX.stops.map((s) => [s.placeName, s.nights]));
    expect(mix.summary.totalNights).toBe(21);
    expect(mix.violations.filter((v) => v.severity === "error")).toEqual([]);
    expect(mix.summary.longestLeg!.drivingMinutes).toBeLessThanOrEqual(270);
    for (const stop of mix.stops) expect(sourceStopIds.has(stop.id)).toBe(false);

    // The mix reuses the sources' places: no new place, and Bath's ideas,
    // star and comment are simply there.
    expect((await t.services.places.list(tripId)).length).toBe(placesBefore);
    const sourceBath = sources[0]!.stops.find((s) => s.placeName === "Bath")!;
    const mixBath = mix.stops.find((s) => s.placeName === "Bath")!;
    expect(mixBath.placeId).toBe(sourceBath.placeId);
    expect(sourceBath.ideas).toHaveLength(2);
    expect(mixBath.ideas).toEqual(sourceBath.ideas);
    expect(mixBath).toMatchObject({ starred: true, commentsCount: 1 });

    // Every option that was there is exactly as it was.
    for (const it of before) expect(after.find((a) => a.id === it.id)).toEqual(it);

    expect(text).toContain("**Coast and Wales**");
    expect(text).toMatch(/From Southern Coasts: Canterbury 2, .*Rye 1\./);
    expect(text).toMatch(/From Wales and the Marches: Tenby 3, St Davids 2, Ludlow 2, Oxford 2\./);
    expect(text).toMatch(/21 nights\. \d+ km, \d+ h \d+ min of driving in total, plus (\d+ h )?\d+ min on \d crossings; longest leg .+ of driving\./);
    expect(text).toMatch(/Shall I choose it\?$/);
  });

  it("mixes straight away when the flow already says what to mix", async () => {
    const { calls, text } = await say(
      flowMessage("mix_options", tripId, { request: "the coast from Southern Coasts and Wales from Wales and the Marches" }),
    );
    expect(calls).toEqual(["get_trip", "get_itinerary", "get_itinerary", "create_itinerary"]);
    expect(text).toContain("**Coast and Wales**");
    // The next message is not read as part of the mix.
    expect((await say("Wales and the Marches and Grand North")).calls).toEqual([]);
  });

  it("does not guess: an answer without two names, or with two it cannot mix, changes nothing", async () => {
    const count = (await t.services.itineraries.list(tripId, "compact")).length;
    await say(flowMessage("mix_options", tripId));
    const vague = await say("Something nice.");
    expect(vague.calls).toEqual([]);
    expect(vague.text).toMatch(/could not tell which two/);

    await say(flowMessage("mix_options", tripId));
    const other = await say("Grand North and Slow Heart of England");
    expect(other.calls).toEqual([]);
    expect(other.text).toMatch(/can only mix Southern Coasts and Wales and the Marches/);
    expect(await t.services.itineraries.list(tripId, "compact")).toHaveLength(count);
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

  it("reuses the trip's places, and says which starred place it left out", async () => {
    const conversation = await interviewed();
    const actor = { kind: "person" as const, label: "Test" };
    const { place: bath } = await t.services.places.create(actor, { tripId: conversation.tripId, name: "Bath", description: "Our own words." });
    await t.services.places.update(actor, bath.id, { starred: true });
    const { place: whitby } = await t.services.places.create(actor, { tripId: conversation.tripId, name: "Whitby", lat: 54.48623, lon: -0.61505 });
    await t.services.places.update(actor, whitby.id, { starred: true });

    const { text } = await say("yes", conversation);
    const creates = conversation.history
      .flatMap((m) => (m.role === "assistant" ? m.toolCalls : []))
      .filter((c) => c.name === "create_itinerary")
      .map((c) => c.args as { stops: Array<Record<string, unknown>> });
    expect(creates.flatMap((c) => c.stops).filter((s) => s.placeId === bath.id)).toHaveLength(1);
    expect(creates.flatMap((c) => c.stops).some((s) => s.placeName === "Bath")).toBe(false);
    expect(text).toMatch(/I left out Whitby, which you starred: it does not fit these four loops/);
    expect((await t.services.places.get(bath.id))).toMatchObject({ description: "Our own words.", usedIn: [expect.anything()] });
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

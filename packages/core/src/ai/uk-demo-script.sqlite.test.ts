// The scripted UK demo end to end through the agent loop, with the real
// services on fixture geocoding, recorded fixture routes and the built-in
// fixture tool server (in process, over the MCP SDK's in-memory transport):
// exactly what the browser tests in CI run against.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAssistant, type AssistantEvent } from "../assistant/agent.js";
import { assistantPrompt, flowMessage, type FeatureRequestsSetup } from "../assistant/prompt.js";
import { FixtureGeocoder, FixtureRouting, loadGeoFixture } from "../geo/fixture.js";
import { InMemoryLegCacheRepository } from "../geo/leg-cache.js";
import { CachedLegService } from "../geo/leg-service.js";
import { roundPoint } from "../geo/math.js";
import { DEMO_TOOL_SERVER } from "../tool-servers/factory.js";
import { AssistantTools } from "../tool-servers/live.js";
import { UNTRUSTED_NOTICE } from "../tool-servers/rules.js";
import { createTestServices, startFakeToolServer, type TestServices } from "../testing/index.js";
import { fixtureIssueStore, fixtureToolServer } from "../tool-servers/fixture-server.js";
import type { AgentMessage } from "./provider.js";
import { ScriptedProvider } from "./scripted-provider.js";
import { UK_DEMO_ITINERARIES, UK_DEMO_MIX, ukDemoScript } from "./uk-demo-script.js";

const fixture = loadGeoFixture();
let t: TestServices;
let tripId: string;
const mainProvider = new ScriptedProvider(ukDemoScript);
const mainHistory: AgentMessage[] = [];
const toolServers = new AssistantTools(async () => [DEMO_TOOL_SERVER]);

beforeAll(async () => {
  t = await createTestServices({
    geocoder: new FixtureGeocoder(fixture),
    legs: new CachedLegService(new FixtureRouting(fixture), new InMemoryLegCacheRepository()),
  });
  await toolServers.reload();
  tripId = (await t.services.trips.create({ kind: "person", label: "Test" }, { title: "UK summer" })).trip.id;
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

interface Conversation {
  tripId: string;
  history: AgentMessage[];
  provider: ScriptedProvider;
  /** The tool servers; the built-in fixture by default. */
  tools?: AssistantTools;
  /** FEATURE_REQUESTS_REPO and who asks; none by default. */
  featureRequests?: FeatureRequestsSetup;
}

/** One user message through the loop; the conversation (by default the main one) carries on. */
async function say(content: string, conversation?: Conversation) {
  const { tripId: trip, history, provider, tools = toolServers, featureRequests } = conversation ?? { tripId, history: mainHistory, provider: mainProvider };
  history.push({ role: "user", content });
  const { system, tail } = assistantPrompt({ today: "2026-12-02", trip: { id: trip, title: "UK summer" } });
  const events: AssistantEvent[] = [];
  const remote = tools.session();
  try {
    for await (const event of runAssistant({ provider, services: t.services, remote, featureRequests }, { system, systemTail: tail, history: [...history] })) {
      events.push(event);
      if (event.type === "message") history.push(event.message);
    }
  } finally {
    await remote.close();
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
    // The search came from the tool server, wrapped as outside text.
    const searched = mainHistory.filter((m) => m.role === "tool" && m.name === "web_search").at(-1);
    expect(JSON.parse((searched as { content: string }).content)).toMatchObject({ notice: UNTRUSTED_NOTICE, source: "Demo search (built in)" });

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
    expect(star.text).toBe("Gave Bath 3 stars (must see).");
    expect(star.events.filter((e) => e.type === "change").map((e) => e.type === "change" && e.summary)).toEqual(["Gave Bath 3 stars"]);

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
    expect(unstar.text).toBe("Bath has no stars any more.");
    expect((await t.services.places.get(bath.id)).stars).toBe(0);
    const two = await say("give Bath 2 stars");
    expect(two.text).toBe("Gave Bath 2 stars (want to).");
    expect((await t.services.places.get(bath.id)).stars).toBe(2);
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
    expect(mixBath).toMatchObject({ stars: 3, starred: true, commentsCount: 1 });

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

describe("ukDemoScript with the owner's gateway", () => {
  // The gateway's tools as it names them, served by the fixture over
  // Streamable HTTP with a key. Checked against these names only: the real
  // gateway could not be reached from where this was written.
  it('searches with search_searxng_web_search, reads the first page with search_web_url_read, and links the ideas', async () => {
    const key = "gateway-test-key";
    const calls: Array<{ name: string; args: unknown }> = [];
    const gateway = await startFakeToolServer({ key, server: () => fixtureToolServer({ style: "gateway", calls }) });
    const tools = new AssistantTools(async () => [{ id: "gw", name: "Gateway", url: gateway.url, key }]);
    try {
      await tools.reload();
      const trip = (await t.services.trips.create({ kind: "person", label: "Test" }, { title: "Gateway trip" })).trip.id;
      await t.services.places.create({ kind: "person", label: "Test" }, { tripId: trip, name: "York" });
      const conversation: Conversation = { tripId: trip, history: [], provider: new ScriptedProvider(ukDemoScript), tools };
      const { calls: toolCalls, text } = await say("ideas for York", conversation);
      expect(conversation.provider.requests[0]!.tools.filter((s) => s.name.startsWith("search_")).map((s) => s.name)).toEqual([
        "search_searxng_web_search",
        "search_web_url_read",
      ]);
      expect(toolCalls).toEqual(["get_trip", "search_searxng_web_search", "search_web_url_read", "add_idea", "add_idea"]);
      expect(calls).toEqual([
        { name: "search_searxng_web_search", args: { query: "York things to do" } },
        { name: "search_web_url_read", args: { url: "https://yorkminster.org/" } },
      ]);
      expect(text).toMatch(/two ideas to York/);
      const york = (await t.services.places.list(trip)).find((p) => p.name === "York")!;
      const { ideas } = await t.services.places.get(york.id);
      expect(ideas.map((i) => i.link)).toEqual(["https://yorkminster.org/", expect.stringMatching(/^https:\/\//)]);
      expect(ideas[0]!.title).toBe("York Minster");

      const read = await say("read https://yorkminster.org/", conversation);
      expect(read.calls).toEqual(["search_web_url_read"]);
      expect(read.text).toMatch(/^The page says: # York Minster – official site One of the largest Gothic cathedrals/);
    } finally {
      await gateway.close();
    }
  });
});

describe("ukDemoScript without a tool server", () => {
  it("says there is no web search instead of inventing ideas", async () => {
    const tools = new AssistantTools(async () => []);
    await tools.reload();
    const trip = (await t.services.trips.create({ kind: "person", label: "Test" }, { title: "Offline trip" })).trip.id;
    await t.services.places.create({ kind: "person", label: "Test" }, { tripId: trip, name: "Bath" });
    const conversation: Conversation = { tripId: trip, history: [], provider: new ScriptedProvider(ukDemoScript), tools };
    const { calls, text } = await say("ideas for Bath", conversation);
    expect(calls).toEqual(["get_trip"]);
    expect(text).toBe("No web search tool is available right now, so I cannot look up ideas for Bath.");
  });
});

describe("ukDemoScript and feature requests (decision 54)", () => {
  const repo = { owner: "octo-org", repo: "there-and-back" };
  const issues = fixtureIssueStore();
  const calls: Array<{ name: string; args: unknown }> = [];
  // The fixture's issue tools, in process, next to its search.
  const github = new AssistantTools(async () => [{ id: "gh", name: "GitHub", inProcess: () => fixtureToolServer({ issues, calls }) }]);

  async function conversation(featureRequests?: FeatureRequestsSetup): Promise<Conversation> {
    await github.reload();
    const trip = (await t.services.trips.create({ kind: "person", label: "Test" }, { title: "Wishes" })).trip.id;
    return { tripId: trip, history: [], provider: new ScriptedProvider(ukDemoScript), tools: github, ...(featureRequests ? { featureRequests } : {}) };
  }

  it("searches and shows a draft without filing, then files on yes and gives the link", async () => {
    const chat = await conversation({ repo, requester: "Anna" });
    const draft = await say("I wish it could show the weather at each stop.", chat);
    expect(draft.calls).toEqual(["github_search_issues"]);
    expect(calls).toEqual([{ name: "github_search_issues", args: { query: "repo:octo-org/there-and-back is:issue is:open show weather each stop" } }]);
    expect(issues.issues).toEqual([]);
    expect(draft.text).toMatch(/^This app cannot show the weather at each stop yet\. I can file a feature request in octo-org\/there-and-back\. Here is the draft:/);
    expect(draft.text).toMatch(/\*\*Show the weather at each stop\*\*/);
    expect(draft.text).toMatch(/Requested through the app by Anna\n\nShall I file it\?$/);

    const filed = await say("Yes, please.", chat);
    expect(filed.calls).toEqual(["github_create_issue"]);
    expect(issues.issues).toEqual([
      expect.objectContaining({
        owner: "octo-org",
        repo: "there-and-back",
        title: "Show the weather at each stop",
        labels: ["from-app"],
        body: expect.stringMatching(/Requested through the app by Anna$/),
      }),
    ]);
    expect(filed.text).toBe("Filed: https://github.com/octo-org/there-and-back/issues/101");

    // The same wish again: the existing request is found and nothing is filed.
    const again = await say("I wish it could show the weather at each stop.", await conversation({ repo, requester: "Ben" }));
    expect(again.calls).toEqual(["github_search_issues"]);
    expect(again.text).toMatch(/someone already asked for it: Show the weather at each stop, https:\/\/github\.com\/octo-org\/there-and-back\/issues\/101/);
    expect(issues.issues).toHaveLength(1);
  });

  it("files nothing on a yes that does not follow a draft", async () => {
    const chat = await conversation({ repo, requester: "Anna" });
    await say("I wish it could print a packing list.", chat);
    await say("star Bath", chat);
    const later = await say("yes", chat);
    expect(later.calls).toEqual([]);
    expect(issues.issues.map((i) => i.title)).not.toContain("Print a packing list");
  });

  it("answers as before without a repository set, even with the issue tools there", async () => {
    const chat = await conversation();
    const { calls: used, text } = await say("I wish it could show the weather at each stop.", chat);
    expect(used).toEqual([]);
    expect(text).toBe("This app cannot show the weather at each stop.");
    expect(chat.provider.requests[0]!.system).not.toMatch(/Feature requests:/);
  });
});

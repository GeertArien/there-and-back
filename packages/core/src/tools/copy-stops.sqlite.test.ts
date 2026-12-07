// Stops given by reference (copyFromStopId) in create_itinerary and add_stop:
// how the assistant mixes parts of existing itineraries into a new one
// without touching them. Since places (decision 48) the new stop is at the
// same shared place as its source, so nothing of the place is copied.
// Through runTool, on a real SQLite database with the fake geo services.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { zodToJsonSchema } from "zod-to-json-schema";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "./index.js";
import { runTool, type ToolErrorCode } from "./types.js";

let t: TestServices;

beforeAll(async () => {
  t = await createTestServices();
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function call(name: string, input: unknown): Promise<Json> {
  const outcome = await runTool(TOOLS, name, input, t.ctx());
  if (!outcome.ok) throw new Error(`${name} failed: ${JSON.stringify(outcome.error)}`);
  return outcome.result;
}

async function fail(name: string, input: unknown, code: ToolErrorCode): Promise<{ message: string; details?: Json }> {
  const outcome = await runTool(TOOLS, name, input, t.ctx());
  expect(outcome.ok, `${name} should fail with ${code}`).toBe(false);
  if (outcome.ok) throw new Error("unreachable");
  expect(outcome.error.code, outcome.error.message).toBe(code);
  return outcome.error;
}

const GHENT = { name: "Ghent", lat: 51.05434, lon: 3.71742 };
const BATH = { placeName: "Bath", lat: 51.38106, lon: -2.35901 };
const YORK = { placeName: "York", lat: 53.95996, lon: -1.08729 };
const EDINBURGH = { placeName: "Edinburgh", lat: 55.95325, lon: -3.18827 };

/** A trip with two itineraries to mix: "Baths and York" (with ideas) and "Scotland". */
async function twoSources() {
  const { trip } = await call("create_trip", { title: "Mix", origin: GHENT, totalNights: 6, startDate: "2027-07-01" });
  const { itinerary: a } = await call("create_itinerary", {
    tripId: trip.id,
    name: "Baths and York",
    theme: "Two cities.",
    stops: [
      {
        ...BATH,
        nights: 2,
        description: "Georgian city.",
        ideas: [
          { title: "Roman Baths", note: "Go early.", link: "https://www.romanbaths.co.uk", bookAhead: true },
          { title: "Royal Crescent" },
        ],
      },
      { ...YORK, nights: 3, description: "Minster and walls." },
    ],
  });
  const { itinerary: b } = await call("create_itinerary", {
    tripId: trip.id,
    name: "Scotland",
    theme: "North.",
    stops: [{ ...EDINBURGH, nights: 4, description: "Castle and Old Town." }],
  });
  return { tripId: trip.id as string, a, b };
}

/** Everything about an itinerary that copying must not change. */
async function snapshot(itineraryId: string): Promise<Json> {
  const it = await call("get_itinerary", { itineraryId });
  return { name: it.name, theme: it.theme, chosen: it.chosen, stops: it.stops };
}

describe("create_itinerary with copyFromStopId", () => {
  it("puts new stops at the sources' places (shared description and ideas); nights override; no lookups", async () => {
    const { tripId, a, b } = await twoSources();
    const [bath, york] = a.stops;
    const [edinburgh] = b.stops;
    const before = [await snapshot(a.id), await snapshot(b.id)];
    const lookups = t.geocoder.queries.length;

    const { itinerary, notices } = await call("create_itinerary", {
      tripId,
      name: "Bath and Scotland",
      theme: "Bath from one, Edinburgh from the other.",
      stops: [
        { copyFromStopId: bath.id },
        { copyFromStopId: edinburgh.id, nights: 2, description: "Two nights are enough." },
        { copyFromStopId: york.id, nights: 2 },
      ],
    });

    expect(t.geocoder.queries.length).toBe(lookups);
    expect(itinerary).toMatchObject({ name: "Bath and Scotland", copiedFromId: null, chosen: false });
    const [cBath, cEdinburgh, cYork] = itinerary.stops;
    expect(itinerary.stops.map((s: Json) => [s.placeName, s.lat, s.lon, s.nights, s.description, s.position])).toEqual([
      ["Bath", BATH.lat, BATH.lon, 2, "Georgian city.", 0],
      ["Edinburgh", EDINBURGH.lat, EDINBURGH.lon, 2, "Castle and Old Town.", 1],
      ["York", YORK.lat, YORK.lon, 2, "Minster and walls.", 2],
    ]);
    // A description given for a place the trip has is not applied, and the result says so.
    expect(notices).toEqual([expect.stringMatching(/^Edinburgh was already a place of this trip, so its description was kept/)]);
    // New stops, at the same places, so with the same ideas.
    for (const [copy, source] of [[cBath, bath], [cEdinburgh, edinburgh], [cYork, york]]) {
      expect(copy.id).not.toBe(source.id);
      expect(copy.itineraryId).toBe(itinerary.id);
      expect(copy.placeId).toBe(source.placeId);
    }
    expect(cBath.ideas).toEqual(bath.ideas);
    expect(itinerary.summary.bookAhead).toEqual([
      expect.objectContaining({ stopId: cBath.id, placeId: bath.placeId, ideaId: bath.ideas[0].id, title: "Roman Baths" }),
    ]);

    // Dates and the summary are derived for the new stops like for any stop.
    expect(itinerary.stops.map((s: Json) => s.arrivalDate)).toEqual(["2027-07-01", "2027-07-03", "2027-07-05"]);
    expect(itinerary.summary.totalNights).toBe(6);
    expect(itinerary.violations.filter((v: Json) => v.severity === "error")).toEqual([]);

    // The legs come from the leg service, for the places' coordinates.
    const points = [GHENT, BATH, EDINBURGH, YORK, GHENT].map((p) => ({ lat: p.lat, lon: p.lon }));
    expect(t.legs.calls.at(-1)!.points).toEqual(points);
    const expected = points.slice(1).map((to, i) => t.legs.route(points[i]!, to, "driving")!);
    expect(itinerary.summary.legs.map((l: Json) => l.durationMinutes)).toEqual(
      expected.map((r) => Math.round(r.durationSeconds / 60)),
    );

    // The sources are exactly as they were.
    expect([await snapshot(a.id), await snapshot(b.id)]).toEqual(before);
  });

  it("mixes stops of other itineraries with new places; ideas given go to the shared place", async () => {
    const { tripId, a } = await twoSources();
    const { itinerary, notices } = await call("create_itinerary", {
      tripId,
      name: "Bath and London",
      theme: "",
      stops: [
        { copyFromStopId: a.stops[0].id, ideas: [{ title: "Thermae Spa", bookAhead: true }, { title: "roman baths ", link: "https://www.romanbaths.co.uk" }] },
        { placeName: "London", nights: 4, description: "New." },
      ],
    });
    expect(notices).toBeUndefined();
    expect(itinerary.stops.map((s: Json) => [s.placeName, s.description])).toEqual([["Bath", "Georgian city."], ["London", "New."]]);
    // The same title and link is the same idea: not added twice.
    const titles = ["Roman Baths", "Royal Crescent", "Thermae Spa"];
    expect(itinerary.stops[0].ideas.map((i: Json) => i.title)).toEqual(titles);
    // Shared: the source itinerary's Bath shows the new idea too.
    expect((await call("get_itinerary", { itineraryId: a.id })).stops[0].ideas.map((i: Json) => i.title)).toEqual(titles);
    expect(itinerary.stops[1]).toMatchObject({ lat: 51.50735, nights: 4 });
  });

  it("is one change, and undo removes the new itinerary and leaves the sources", async () => {
    const { tripId, a, b } = await twoSources();
    const before = [await snapshot(a.id), await snapshot(b.id)];
    const { itinerary, changeId } = await call("create_itinerary", {
      tripId,
      name: "Mixed",
      theme: "",
      stops: [{ copyFromStopId: a.stops[0].id }, { copyFromStopId: b.stops[0].id }],
    });
    const { changes } = await call("list_changes", { tripId, limit: 1 });
    expect(changes[0]).toMatchObject({ id: changeId, action: "create_itinerary", summary: 'Created "Mixed" with 2 stops' });

    await call("undo_last_change", { tripId });
    await fail("get_itinerary", { itineraryId: itinerary.id }, "not_found");
    expect((await call("get_trip", { tripId })).itineraries.map((i: Json) => i.name)).toEqual(["Baths and York", "Scotland"]);
    expect([await snapshot(a.id), await snapshot(b.id)]).toEqual(before);
  });

  it("refuses unclear or wrong stops with a message that says what to do, and writes nothing", async () => {
    const { tripId, a } = await twoSources();
    const base = { tripId, name: "X", theme: "" };
    const bathId = a.stops[0].id;

    const both = await fail("create_itinerary", { ...base, stops: [{ copyFromStopId: bathId }, { ...YORK, copyFromStopId: bathId, nights: 1 }] }, "invalid_input");
    expect(both.message).toMatch(/^Stop 2 needs exactly one of placeId .*, placeName .* or copyFromStopId/);
    const neither = await fail("create_itinerary", { ...base, stops: [{ nights: 2, description: "?" }] }, "invalid_input");
    expect(neither.message).toMatch(/^Stop 1 needs exactly one of placeId/);
    const noNights = await fail("create_itinerary", { ...base, stops: [{ ...YORK }] }, "invalid_input");
    expect(noNights.message).toMatch(/Stop 1 \(York\) needs nights/);
    const coords = await fail("create_itinerary", { ...base, stops: [{ copyFromStopId: bathId, lat: 51, lon: -2 }] }, "invalid_input");
    expect(coords.message).toMatch(/leave out lat, lon and country/);
    await fail("create_itinerary", { ...base, stops: [{ copyFromStopId: bathId, nights: 0 }] }, "invalid_input");
    await fail("create_itinerary", { ...base, stops: [{ copyFromStopId: "" }] }, "invalid_input");

    const unknown = await fail("create_itinerary", { ...base, stops: [{ ...YORK, nights: 1 }, { copyFromStopId: "nope" }] }, "not_found");
    expect(unknown.message).toMatch(/^Stop 2: there is no stop with id "nope" to copy/);
    expect(unknown.details).toEqual({ copyFromStopId: "nope" });

    const other = await twoSources();
    const foreign = await fail("create_itinerary", { ...base, stops: [{ copyFromStopId: other.a.stops[1].id }] }, "invalid_input");
    expect(foreign.message).toMatch(/^Stop 1: stop "[^"]+" \(York\) belongs to another trip/);

    expect((await call("get_trip", { tripId })).itineraries).toHaveLength(2);
  });

  it("keeps the input schema a plain object, with all three ways to give a stop's place optional", () => {
    for (const name of ["create_itinerary", "add_stop"]) {
      const schema = zodToJsonSchema(TOOLS.find((tool) => tool.name === name)!.input, { $refStrategy: "none" }) as Json;
      expect(schema.type).toBe("object");
      expect(schema).not.toHaveProperty("anyOf");
      const stop = name === "create_itinerary" ? schema.properties.stops.items : schema;
      expect(stop.type).toBe("object");
      expect(stop.properties.copyFromStopId).toMatchObject({ type: "string", description: expect.stringMatching(/new id/) });
      expect(stop.properties.placeName.type).toBe("string");
      expect(stop.properties.placeId.type).toBe("string");
      expect(stop.properties.description.type).toBe("string");
      expect(stop.properties).not.toHaveProperty("reason");
      for (const key of ["placeId", "placeName", "copyFromStopId", "nights"]) expect(stop.required ?? []).not.toContain(key);
    }
  });
});

describe("add_stop with copyFromStopId", () => {
  it("adds a stop at the source's place at a position, with a new id, and undo takes it away again", async () => {
    const { tripId, a, b } = await twoSources();
    const before = await snapshot(a.id);
    const added = await call("add_stop", { itineraryId: b.id, copyFromStopId: a.stops[0].id, nights: 1, position: 0 });
    const [copy, edinburgh] = added.itinerary.stops;
    expect(copy).toMatchObject({ placeName: "Bath", placeId: a.stops[0].placeId, lat: BATH.lat, nights: 1, description: "Georgian city.", position: 0 });
    expect(copy.id).not.toBe(a.stops[0].id);
    expect(copy.ideas.map((i: Json) => i.title)).toEqual(["Roman Baths", "Royal Crescent"]);
    expect(edinburgh.id).toBe(b.stops[0].id);
    const { changes } = await call("list_changes", { tripId, limit: 1 });
    expect(changes[0].summary).toBe('Added Bath (1 night) to "Scotland"');
    expect(await snapshot(a.id)).toEqual(before);

    await call("undo_last_change", { tripId });
    expect((await call("get_itinerary", { itineraryId: b.id })).stops.map((s: Json) => s.id)).toEqual([edinburgh.id]);
    expect(await snapshot(a.id)).toEqual(before);
  });

  it("adds the same place again in the same itinerary too, and refuses the same mistakes", async () => {
    const { a } = await twoSources();
    const again = await call("add_stop", { itineraryId: a.id, copyFromStopId: a.stops[0].id, description: "Back to Bath." });
    expect(again.itinerary.stops.map((s: Json) => [s.placeName, s.nights, s.description])).toEqual([
      ["Bath", 2, "Georgian city."],
      ["York", 3, "Minster and walls."],
      ["Bath", 2, "Georgian city."],
    ]);
    expect(again.notices).toEqual([expect.stringMatching(/its description was kept/)]);
    // A place twice in a route lists its book-ahead ideas once.
    expect(again.itinerary.summary.bookAhead).toHaveLength(1);

    const both = await fail("add_stop", { itineraryId: a.id, ...YORK, nights: 1, copyFromStopId: a.stops[0].id }, "invalid_input");
    expect(both.message).toMatch(/^The stop needs exactly one of placeId/);
    const neither = await fail("add_stop", { itineraryId: a.id, nights: 1 }, "invalid_input");
    expect(neither.message).toMatch(/^The stop needs exactly one of placeId/);
    await fail("add_stop", { itineraryId: a.id, placeName: "York" }, "invalid_input");
    await fail("add_stop", { itineraryId: a.id, copyFromStopId: "nope" }, "not_found");
    const other = await twoSources();
    await fail("add_stop", { itineraryId: a.id, copyFromStopId: other.b.stops[0].id }, "invalid_input");
    expect((await call("get_itinerary", { itineraryId: a.id })).stops).toHaveLength(3);
  });
});

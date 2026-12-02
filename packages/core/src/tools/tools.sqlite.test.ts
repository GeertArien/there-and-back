// Every tool through runTool, on a real SQLite database with the fake geo
// services: the happy path, and the input checks an LLM is most likely to
// trip over.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "./index.js";
import { runTool, type ToolErrorCode } from "./types.js";
import { placeNotFoundMessage } from "../services/places.js";

let t: TestServices;

beforeAll(async () => {
  t = await createTestServices();
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

// Tool results are plain JSON for the adapters; the tests read them loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function call(name: string, input: unknown): Promise<Json> {
  const outcome = await runTool(TOOLS, name, input, t.ctx());
  if (!outcome.ok) throw new Error(`${name} failed: ${JSON.stringify(outcome.error)}`);
  return outcome.result;
}

async function fail(name: string, input: unknown, code: ToolErrorCode): Promise<Json> {
  const outcome = await runTool(TOOLS, name, input, t.ctx());
  expect(outcome.ok, `${name} should fail with ${code}`).toBe(false);
  if (outcome.ok) return null;
  expect(outcome.error.code).toBe(code);
  return outcome.error;
}

const BATH = { placeName: "Bath", lat: 51.38106, lon: -2.35901 };
const YORK = { placeName: "York", lat: 53.95996, lon: -1.08729 };

async function newTrip(extra: Record<string, unknown> = {}): Promise<string> {
  const { trip } = await call("create_trip", { title: "UK loop", ...extra });
  return trip.id;
}

describe("the registry", () => {
  it("has one entry per tool of the decisions table, each with a unique REST binding", () => {
    expect(TOOLS.map((tool) => tool.name).sort()).toEqual(
      [
        "list_trips", "create_trip", "get_trip", "update_brief", "list_itineraries", "create_itinerary",
        "get_itinerary", "update_itinerary", "copy_itinerary", "choose_itinerary", "delete_itinerary",
        "add_stop", "update_stop", "move_stop", "remove_stop", "add_idea", "update_idea", "remove_idea",
        "list_changes", "undo_last_change", "find_place", "web_search",
      ].sort(),
    );
    const bindings = TOOLS.map((tool) => `${tool.rest.method} ${tool.rest.path}`);
    expect(new Set(bindings).size).toBe(TOOLS.length);
    for (const tool of TOOLS) {
      // Every :param in the path is an input key, so REST can fill it in.
      for (const param of tool.rest.path.match(/:(\w+)/g) ?? []) {
        expect(Object.keys(tool.input.shape)).toContain(param.slice(1));
      }
      expect(tool.mutates).toBe(tool.rest.method !== "GET");
      expect(tool.input._def.typeName).toBe("ZodObject");
    }
  });
});

describe("trips", () => {
  it("create_trip, get_trip, list_trips and update_brief", async () => {
    const created = await call("create_trip", {
      title: "Summer",
      startDate: "2027-07-01",
      origin: { name: "Ghent", country: "BE" },
      totalNights: 14,
      interests: ["coast"],
    });
    expect(created.changeId).toEqual(expect.any(String));
    expect(created.trip).toMatchObject({
      title: "Summer",
      startDate: "2027-07-01",
      origin: { name: "Ghent", lat: 51.05434, lon: 3.71742 },
      transportMode: "car",
      totalNights: 14,
      interests: ["coast"],
      constraints: [],
      itineraries: [],
    });

    const updated = await call("update_brief", {
      tripId: created.trip.id,
      brief: "Slow, coastal, no big cities.",
      startDate: null,
      origin: { name: "Home", lat: 51.123456789, lon: 3.987654321 },
      transportMode: "bicycle",
      maxDriveHoursPerLeg: 4.5,
      paceRules: "2 nights minimum",
      constraints: ["no ferries"],
    });
    expect(updated.trip).toMatchObject({
      brief: "Slow, coastal, no big cities.",
      startDate: null,
      origin: { name: "Home", lat: 51.12346, lon: 3.98765 },
      transportMode: "bicycle",
      maxDriveHoursPerLeg: 4.5,
      totalNights: 14,
      constraints: ["no ferries"],
    });

    const got = await call("get_trip", { tripId: created.trip.id });
    expect(got.paceRules).toBe("2 nights minimum");
    const list = await call("list_trips", {});
    expect(list.trips.map((tr: Json) => tr.id)).toContain(created.trip.id);
  });

  it("get_trip lists the itineraries compactly", async () => {
    const tripId = await newTrip();
    await call("create_itinerary", { tripId, name: "A", theme: "Old towns", stops: [{ ...BATH, nights: 2, reason: "Baths" }] });
    const trip = await call("get_trip", { tripId });
    expect(trip.itineraries).toEqual([
      {
        id: expect.any(String),
        name: "A",
        theme: "Old towns",
        chosen: false,
        createdBy: "person",
        totalNights: 2,
        stops: [{ placeName: "Bath", nights: 2 }],
      },
    ]);
  });

  it("update_brief: an unknown origin is invalid_input that points to find_place", async () => {
    const tripId = await newTrip();
    const error = await fail("update_brief", { tripId, origin: { name: "Atlantis" } }, "invalid_input");
    // One sentence for people first, then the hint for a model.
    const [forPeople, ...rest] = error.message.split(/(?<=\.) /);
    expect(forPeople).toBe('Could not find "Atlantis": try another spelling or a nearby town, or add the country.');
    expect(rest.join(" ")).toMatch(/^To pick a match yourself, call find_place .* lat and lon\.$/);
    expect(error.details).toEqual({ place: "Atlantis" });
  });

  it("add_stop: an unknown place answers the same message", async () => {
    const tripId = await newTrip();
    const { itinerary } = await call("create_itinerary", { tripId, name: "A", theme: "", stops: [] });
    const error = await fail("add_stop", { itineraryId: itinerary.id, placeName: "Atlantis", nights: 1 }, "invalid_input");
    expect(error.message).toBe(placeNotFoundMessage("Atlantis"));
  });

  it("update_brief: the country hint picks the right match", async () => {
    const tripId = await newTrip();
    const { trip } = await call("update_brief", { tripId, origin: { name: "Newport", country: "US" } });
    expect(trip.origin).toEqual({ name: "Newport", lat: 41.49008, lon: -71.31283 });
  });

  it("update_brief rejects bad dates, empty input and non-integer nights", async () => {
    const tripId = await newTrip();
    await fail("update_brief", { tripId, startDate: "2027-02-30" }, "invalid_input");
    await fail("update_brief", { tripId, startDate: "1 July" }, "invalid_input");
    await fail("update_brief", { tripId }, "invalid_input");
    await fail("update_brief", { tripId, totalNights: 2.5 }, "invalid_input");
    await fail("update_brief", { tripId, transportMode: "train" }, "invalid_input");
    await fail("update_brief", { tripId: "nope", title: "x" }, "not_found");
    await fail("get_trip", { tripId: "nope" }, "not_found");
  });
});

describe("itineraries", () => {
  it("create_itinerary geocodes stops without coordinates and returns the full shape", async () => {
    const tripId = await newTrip({ origin: { name: "Dover" }, totalNights: 5, startDate: "2027-07-01" });
    const result = await call("create_itinerary", {
      tripId,
      name: "Classic",
      theme: "The famous ones.",
      stops: [
        { placeName: "Bath", nights: 2, reason: "Georgian city.", ideas: [{ title: "Roman Baths", bookAhead: true, link: "https://www.romanbaths.co.uk" }] },
        { placeName: "York", country: "GB", nights: 3, reason: "Minster and walls." },
      ],
    });
    expect(result.changeId).toEqual(expect.any(String));
    const it = result.itinerary;
    expect(it).toMatchObject({ name: "Classic", theme: "The famous ones.", chosen: false, createdBy: "person", copiedFromId: null });
    expect(it.stops.map((s: Json) => [s.placeName, s.lat, s.position, s.arrivalDate, s.departureDate])).toEqual([
      ["Bath", 51.38106, 0, "2027-07-01", "2027-07-03"],
      ["York", 53.95996, 1, "2027-07-03", "2027-07-06"],
    ]);
    expect(it.stops[0].ideas[0]).toMatchObject({ title: "Roman Baths", bookAhead: true, position: 0 });
    expect(it.summary.legs).toHaveLength(3);
    expect(it.summary.bookAhead).toEqual([
      expect.objectContaining({ placeName: "Bath", title: "Roman Baths", link: "https://www.romanbaths.co.uk" }),
    ]);
    expect(it.violations).toEqual([]);
  });

  it("create_itinerary is one change and records the AI as creator", async () => {
    const tripId = await newTrip();
    const ai = { kind: "ai" as const, label: "Claude" };
    const outcome = await runTool(
      TOOLS,
      "create_itinerary",
      { tripId, name: "AI", theme: "", stops: [{ ...BATH, nights: 1, reason: "" }, { ...YORK, nights: 1, reason: "" }] },
      t.ctx(ai),
    );
    expect(outcome.ok).toBe(true);
    const changes = await call("list_changes", { tripId });
    expect(changes.changes.map((c: Json) => c.action)).toEqual(["create_itinerary", "create_trip"]);
    expect(changes.changes[0]).toMatchObject({ actor: ai, summary: 'Created "AI" with 2 stops', undone: false });
    const trip = await call("get_trip", { tripId });
    expect(trip.itineraries[0].createdBy).toBe("ai");
  });

  it("create_itinerary input checks", async () => {
    const tripId = await newTrip();
    const base = { tripId, name: "X", theme: "" };
    await fail("create_itinerary", { ...base, stops: [{ ...BATH, nights: 0, reason: "" }] }, "invalid_input");
    await fail("create_itinerary", { ...base, stops: [{ ...BATH, nights: 1.5, reason: "" }] }, "invalid_input");
    await fail("create_itinerary", { ...base, stops: [{ placeName: "Bath", lat: 51, nights: 1, reason: "" }] }, "invalid_input");
    await fail("create_itinerary", { ...base, stops: [{ ...BATH, lat: 91, nights: 1, reason: "" }] }, "invalid_input");
    await fail(
      "create_itinerary",
      { ...base, stops: [{ ...BATH, nights: 1, reason: "", ideas: [{ title: "x", link: "ftp://example.com" }] }] },
      "invalid_input",
    );
    await fail("create_itinerary", { ...base, tripId: "nope", stops: [] }, "not_found");
    // Nothing was written by the failed calls.
    expect((await call("get_trip", { tripId })).itineraries).toEqual([]);
  });

  it("list_itineraries compact and full; get_itinerary with and without geometry, from query strings", async () => {
    const tripId = await newTrip({ origin: { name: "Ghent" } });
    const { itinerary } = await call("create_itinerary", {
      tripId, name: "A", theme: "", stops: [{ ...BATH, nights: 2, reason: "" }],
    });
    const compact = await call("list_itineraries", { tripId });
    expect(compact.itineraries[0]).toEqual(expect.objectContaining({ id: itinerary.id, stops: [{ placeName: "Bath", nights: 2 }] }));
    expect(compact.itineraries[0]).not.toHaveProperty("summary");
    const full = await call("list_itineraries", { tripId, detail: "full" });
    expect(full.itineraries[0].summary.legs).toHaveLength(2);

    const plain = await call("get_itinerary", { itineraryId: itinerary.id, includeGeometry: "false" });
    expect(plain.summary.legs.every((l: Json) => l.geometry === null)).toBe(true);
    const withGeometry = await call("get_itinerary", { itineraryId: itinerary.id, includeGeometry: "true" });
    expect(withGeometry.summary.legs.every((l: Json) => typeof l.geometry === "string")).toBe(true);
    await fail("get_itinerary", { itineraryId: itinerary.id, includeGeometry: "yes" }, "invalid_input");
    await fail("get_itinerary", { itineraryId: "nope" }, "not_found");
  });

  it("update_itinerary, copy_itinerary, choose_itinerary and delete_itinerary", async () => {
    const tripId = await newTrip();
    const { itinerary: a } = await call("create_itinerary", {
      tripId, name: "A", theme: "", stops: [{ ...BATH, nights: 2, reason: "", ideas: [{ title: "Baths" }] }],
    });
    const renamed = await call("update_itinerary", { itineraryId: a.id, name: "Bath only", theme: "Just Bath." });
    expect(renamed.itinerary).toMatchObject({ name: "Bath only", theme: "Just Bath." });

    const { itinerary: copy } = await call("copy_itinerary", { itineraryId: a.id });
    expect(copy).toMatchObject({ name: "Copy of Bath only", copiedFromId: a.id, chosen: false });

    const chosen = await call("choose_itinerary", { itineraryId: copy.id });
    expect(chosen.itinerary.chosen).toBe(true);
    const unchosen = await call("choose_itinerary", { itineraryId: copy.id, chosen: false });
    expect(unchosen.itinerary.chosen).toBe(false);

    const deleted = await call("delete_itinerary", { itineraryId: a.id });
    expect(deleted).toMatchObject({ changeId: expect.any(String), deletedItineraryId: a.id, tripId });
    expect((await call("get_trip", { tripId })).itineraries.map((i: Json) => i.id)).toEqual([copy.id]);
    await fail("update_itinerary", { itineraryId: a.id, name: "x" }, "not_found");
    await fail("update_itinerary", { itineraryId: copy.id }, "invalid_input");
  });
});

describe("stops and ideas", () => {
  it("add_stop, update_stop, move_stop and remove_stop", async () => {
    const tripId = await newTrip({ totalNights: 4 });
    const { itinerary } = await call("create_itinerary", { tripId, name: "Coast", theme: "", stops: [{ ...BATH, nights: 2, reason: "" }] });
    const added = await call("add_stop", { itineraryId: itinerary.id, placeName: "York", nights: 1, position: 0 });
    expect(added.itinerary.stops.map((s: Json) => [s.placeName, s.position])).toEqual([["York", 0], ["Bath", 1]]);

    const bath = added.itinerary.stops[1];
    const updated = await call("update_stop", { stopId: bath.id, nights: 3, reason: "More time." });
    expect(updated.itinerary.stops[1]).toMatchObject({ id: bath.id, nights: 3, reason: "More time." });
    const changes = await call("list_changes", { tripId, limit: "1" });
    expect(changes.changes[0].summary).toBe('Changed Bath to 3 nights in "Coast"');

    const renamed = await call("update_stop", { stopId: bath.id, placeName: "Edinburgh" });
    expect(renamed.itinerary.stops[1]).toMatchObject({ id: bath.id, placeName: "Edinburgh", lat: 55.95325 });

    const moved = await call("move_stop", { stopId: bath.id, position: 0 });
    expect(moved.itinerary.stops.map((s: Json) => s.placeName)).toEqual(["Edinburgh", "York"]);
    expect(moved).not.toHaveProperty("fromItinerary");

    const removed = await call("remove_stop", { stopId: bath.id });
    expect(removed.itinerary.stops.map((s: Json) => [s.placeName, s.position])).toEqual([["York", 0]]);

    await fail("add_stop", { itineraryId: itinerary.id, ...BATH, nights: 1, position: 5 }, "invalid_input");
    await fail("add_stop", { itineraryId: itinerary.id, ...BATH, nights: 0 }, "invalid_input");
    await fail("add_stop", { itineraryId: itinerary.id, placeName: "Atlantis", nights: 1 }, "invalid_input");
    await fail("update_stop", { stopId: bath.id, nights: 2 }, "not_found");
    await fail("move_stop", { stopId: removed.itinerary.stops[0].id, position: 3 }, "invalid_input");
  });

  it("move_stop between itineraries returns both", async () => {
    const tripId = await newTrip();
    const { itinerary: a } = await call("create_itinerary", { tripId, name: "Slow North", theme: "", stops: [{ ...YORK, nights: 2, reason: "" }] });
    const { itinerary: b } = await call("create_itinerary", { tripId, name: "Our mix", theme: "", stops: [{ ...BATH, nights: 2, reason: "" }] });
    const moved = await call("move_stop", { stopId: a.stops[0].id, toItineraryId: b.id, position: 1 });
    expect(moved.itinerary.stops.map((s: Json) => s.id)).toEqual([b.stops[0].id, a.stops[0].id]);
    expect(moved.fromItinerary.stops).toEqual([]);
    const { changes } = await call("list_changes", { tripId, limit: 1 });
    expect(changes[0].summary).toBe('Moved York from "Slow North" to "Our mix"');

    const otherTrip = await newTrip();
    const { itinerary: c } = await call("create_itinerary", { tripId: otherTrip, name: "C", theme: "", stops: [] });
    await fail("move_stop", { stopId: a.stops[0].id, toItineraryId: c.id, position: 0 }, "invalid_input");
  });

  it("add_idea, update_idea and remove_idea", async () => {
    const tripId = await newTrip();
    const { itinerary } = await call("create_itinerary", { tripId, name: "A", theme: "", stops: [{ ...BATH, nights: 2, reason: "" }] });
    const stopId = itinerary.stops[0].id;
    const first = await call("add_idea", { stopId, title: "Roman Baths", bookAhead: true, link: "https://example.com/baths" });
    expect(first.ideaId).toEqual(expect.any(String));
    const second = await call("add_idea", { stopId, title: "Thermae Spa" });
    expect(second.itinerary.stops[0].ideas.map((i: Json) => [i.title, i.position])).toEqual([
      ["Roman Baths", 0],
      ["Thermae Spa", 1],
    ]);
    expect(second.itinerary.summary.bookAhead).toHaveLength(1);

    const updated = await call("update_idea", { ideaId: first.ideaId, link: null, note: "Go early." });
    expect(updated.itinerary.stops[0].ideas[0]).toMatchObject({ link: null, note: "Go early." });

    const removed = await call("remove_idea", { ideaId: first.ideaId });
    expect(removed.itinerary.stops[0].ideas.map((i: Json) => [i.title, i.position])).toEqual([["Thermae Spa", 0]]);

    await fail("add_idea", { stopId, title: "x", link: "javascript:alert(1)" }, "invalid_input");
    await fail("add_idea", { stopId, title: "" }, "invalid_input");
    await fail("update_idea", { ideaId: first.ideaId, title: "x" }, "not_found");
    await fail("update_idea", { ideaId: second.ideaId }, "invalid_input");
  });
});

describe("changes and places", () => {
  it("list_changes newest first, undo_last_change, and nothing left to undo", async () => {
    const tripId = await newTrip();
    await call("update_brief", { tripId, totalNights: 7 });
    const { changes } = await call("list_changes", { tripId });
    expect(changes.map((c: Json) => c.action)).toEqual(["update_brief", "create_trip"]);
    expect(changes[0]).toEqual({
      id: expect.any(String),
      seq: expect.any(Number),
      actor: { kind: "person", label: "Test" },
      action: "update_brief",
      summary: "Updated the brief: total nights",
      createdAt: expect.any(String),
      undone: false,
    });
    expect(changes[0].seq).toBeGreaterThan(changes[1].seq);

    const undone = await call("undo_last_change", { tripId });
    expect(undone.undone).toMatchObject({ id: changes[0].id, undone: true });
    expect((await call("get_trip", { tripId })).totalNights).toBeNull();
    await fail("undo_last_change", { tripId }, "conflict");
    await fail("list_changes", { tripId, limit: "0" }, "invalid_input");
    await fail("list_changes", { tripId: "nope" }, "not_found");
  });

  it("find_place answers matches best first, with a country filter and a string limit", async () => {
    const all = await call("find_place", { query: "St Ives" });
    expect(all.places.map((p: Json) => p.label)).toEqual([
      "St Ives, Cornwall, England",
      "St Ives, Cambridgeshire, England",
    ]);
    const one = await call("find_place", { query: "Newport", country: "US", limit: "1" });
    expect(one.places).toEqual([expect.objectContaining({ label: "Newport, Rhode Island, United States" })]);
    await fail("find_place", { query: "Newport", country: "USA" }, "invalid_input");
  });
});

describe("without a geocoder", () => {
  let bare: TestServices;
  beforeAll(async () => {
    bare = await createTestServices({ geocoder: null });
  }, 60_000);
  afterAll(async () => {
    await bare?.cleanup();
  });

  it("answers unavailable when a place needs looking up, and works with coordinates", async () => {
    const created = await runTool(TOOLS, "create_trip", { title: "T", origin: { name: "Ghent" } }, bare.ctx());
    expect(created).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const ok = await runTool(TOOLS, "create_trip", { title: "T", origin: { name: "Home", lat: 51, lon: 3.7 } }, bare.ctx());
    expect(ok.ok).toBe(true);
    const found = await runTool(TOOLS, "find_place", { query: "Ghent" }, bare.ctx());
    expect(found).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
});

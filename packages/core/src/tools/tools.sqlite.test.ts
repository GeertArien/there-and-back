// Every tool through runTool, on a real SQLite database with the fake geo
// services: the happy path, and the input checks an LLM is most likely to
// trip over.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "./index.js";
import { runTool, type ToolErrorCode } from "./types.js";
import { placeNotFoundMessage } from "../services/geocoding.js";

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
        "add_connection", "update_connection", "move_connection", "remove_connection",
        "list_places", "get_place", "create_place", "update_place", "delete_place", "refresh_place_images",
        "add_place_comment", "update_place_comment", "remove_place_comment",
        "list_changes", "undo_last_change", "find_place",
        "list_trip_members", "share_trip", "unshare_trip", "leave_trip", "list_users",
      ].sort(),
    );
    const rest = (name: string) => TOOLS.find((tool) => tool.name === name)!.rest;
    expect(rest("find_place")).toEqual({ method: "GET", path: "/geocode" });
    expect(rest("list_places")).toEqual({ method: "GET", path: "/trips/:tripId/places" });
    expect(rest("add_idea")).toEqual({ method: "POST", path: "/ideas" });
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
    await call("create_itinerary", { tripId, name: "A", theme: "Old towns", stops: [{ ...BATH, nights: 2, description: "Baths" }] });
    const trip = await call("get_trip", { tripId });
    const [place] = trip.places;
    expect(trip.itineraries).toEqual([
      {
        id: expect.any(String),
        name: "A",
        theme: "Old towns",
        chosen: false,
        createdBy: "person",
        totalNights: 2,
        stops: [{ stopId: expect.any(String), placeId: place.id, placeName: "Bath", nights: 2 }],
        connections: [],
        images: [],
      },
    ]);
    expect(trip.places).toEqual([{ id: expect.any(String), name: "Bath", stars: 0, starred: false, region: "", usedInCount: 1 }]);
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
        { placeName: "Bath", nights: 2, description: "Georgian city.", ideas: [{ title: "Roman Baths", bookAhead: true, link: "https://www.romanbaths.co.uk" }] },
        { placeName: "York", country: "GB", nights: 3, description: "Minster and walls." },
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
      { tripId, name: "AI", theme: "", stops: [{ ...BATH, nights: 1 }, { ...YORK, nights: 1 }] },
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
    await fail("create_itinerary", { ...base, stops: [{ ...BATH, nights: 0 }] }, "invalid_input");
    await fail("create_itinerary", { ...base, stops: [{ ...BATH, nights: 1.5 }] }, "invalid_input");
    await fail("create_itinerary", { ...base, stops: [{ placeName: "Bath", lat: 51, nights: 1 }] }, "invalid_input");
    await fail("create_itinerary", { ...base, stops: [{ ...BATH, lat: 91, nights: 1 }] }, "invalid_input");
    await fail(
      "create_itinerary",
      { ...base, stops: [{ ...BATH, nights: 1, ideas: [{ title: "x", link: "ftp://example.com" }] }] },
      "invalid_input",
    );
    await fail("create_itinerary", { ...base, tripId: "nope", stops: [] }, "not_found");
    // Nothing was written by the failed calls.
    expect((await call("get_trip", { tripId })).itineraries).toEqual([]);
  });

  it("list_itineraries compact and full; get_itinerary with and without geometry, from query strings", async () => {
    const tripId = await newTrip({ origin: { name: "Ghent" } });
    const { itinerary } = await call("create_itinerary", {
      tripId, name: "A", theme: "", stops: [{ ...BATH, nights: 2 }],
    });
    const compact = await call("list_itineraries", { tripId });
    expect(compact.itineraries[0]).toEqual(expect.objectContaining({ id: itinerary.id, stops: [{ stopId: itinerary.stops[0].id, placeId: itinerary.stops[0].placeId, placeName: "Bath", nights: 2 }] }));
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
      tripId, name: "A", theme: "", stops: [{ ...BATH, nights: 2, ideas: [{ title: "Baths" }] }],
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
    const { itinerary } = await call("create_itinerary", { tripId, name: "Coast", theme: "", stops: [{ ...BATH, nights: 2 }] });
    const added = await call("add_stop", { itineraryId: itinerary.id, placeName: "York", nights: 1, position: 0 });
    expect(added.itinerary.stops.map((s: Json) => [s.placeName, s.position])).toEqual([["York", 0], ["Bath", 1]]);

    const bath = added.itinerary.stops[1];
    const updated = await call("update_stop", { stopId: bath.id, nights: 3 });
    expect(updated.itinerary.stops[1]).toMatchObject({ id: bath.id, nights: 3 });
    const changes = await call("list_changes", { tripId, limit: "1" });
    expect(changes.changes[0].summary).toBe('Changed Bath to 3 nights in "Coast"');

    // Another place for the stop: found or added, and the stop keeps its id.
    const renamed = await call("update_stop", { stopId: bath.id, placeName: "Edinburgh", description: "Castle." });
    expect(renamed.itinerary.stops[1]).toMatchObject({ id: bath.id, placeName: "Edinburgh", lat: 55.95325, description: "Castle." });
    expect(renamed.itinerary.stops[1].placeId).not.toBe(bath.placeId);
    expect((await call("list_changes", { tripId, limit: 1 })).changes[0].summary).toBe(
      'Edinburgh is now used at stop 2 in "Coast", instead of Bath',
    );
    const back = await call("update_stop", { stopId: bath.id, placeId: bath.placeId, nights: 2 });
    expect(back.itinerary.stops[1]).toMatchObject({ id: bath.id, placeId: bath.placeId, placeName: "Bath", nights: 2 });
    await call("update_stop", { stopId: bath.id, placeName: "Edinburgh" });
    // Not the place's own fields: those are update_place's.
    const own = await fail("update_stop", { stopId: bath.id, description: "x" }, "invalid_input");
    expect(own.message).toMatch(/use update_place/);
    await fail("update_stop", { stopId: bath.id }, "invalid_input");
    await fail("update_stop", { stopId: bath.id, placeId: "nope" }, "not_found");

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
    const { itinerary: a } = await call("create_itinerary", { tripId, name: "Slow North", theme: "", stops: [{ ...YORK, nights: 2 }] });
    const { itinerary: b } = await call("create_itinerary", { tripId, name: "Our mix", theme: "", stops: [{ ...BATH, nights: 2 }] });
    const moved = await call("move_stop", { stopId: a.stops[0].id, toItineraryId: b.id, position: 1 });
    expect(moved.itinerary.stops.map((s: Json) => s.id)).toEqual([b.stops[0].id, a.stops[0].id]);
    expect(moved.fromItinerary.stops).toEqual([]);
    const { changes } = await call("list_changes", { tripId, limit: 1 });
    expect(changes[0].summary).toBe('Moved York from "Slow North" to "Our mix"');

    const otherTrip = await newTrip();
    const { itinerary: c } = await call("create_itinerary", { tripId: otherTrip, name: "C", theme: "", stops: [] });
    await fail("move_stop", { stopId: a.stops[0].id, toItineraryId: c.id, position: 0 }, "invalid_input");
  });

  it("add_idea (at a place, or at a stop's place), update_idea and remove_idea", async () => {
    const tripId = await newTrip();
    const { itinerary } = await call("create_itinerary", { tripId, name: "A", theme: "", stops: [{ ...BATH, nights: 2 }] });
    const { itinerary: other } = await call("create_itinerary", { tripId, name: "B", theme: "", stops: [{ placeName: "Bath", nights: 1 }] });
    const stopId = itinerary.stops[0].id;
    const placeId = itinerary.stops[0].placeId;
    expect(other.stops[0].placeId).toBe(placeId);

    const first = await call("add_idea", { stopId, title: "Roman Baths", bookAhead: true, link: "https://example.com/baths" });
    expect(first.ideaId).toEqual(expect.any(String));
    expect(first.place).toMatchObject({ id: placeId, name: "Bath", ideasCount: 1 });
    const second = await call("add_idea", { placeId, title: "Thermae Spa" });
    expect(second.place.ideas.map((i: Json) => [i.title, i.position])).toEqual([
      ["Roman Baths", 0],
      ["Thermae Spa", 1],
    ]);
    const { changes } = await call("list_changes", { tripId, limit: 1 });
    expect(changes[0].summary).toBe('Added the idea "Thermae Spa" to Bath');
    // Shared: both itineraries show the ideas, and both list the one to book ahead.
    for (const id of [itinerary.id, other.id]) {
      const it = await call("get_itinerary", { itineraryId: id });
      expect(it.stops[0].ideas.map((i: Json) => i.title)).toEqual(["Roman Baths", "Thermae Spa"]);
      expect(it.summary.bookAhead).toEqual([expect.objectContaining({ stopId: it.stops[0].id, placeId, title: "Roman Baths" })]);
    }

    const updated = await call("update_idea", { ideaId: first.ideaId, link: null, note: "Go early." });
    expect(updated.place.ideas[0]).toMatchObject({ link: null, note: "Go early." });

    const removed = await call("remove_idea", { ideaId: first.ideaId });
    expect(removed.place.ideas.map((i: Json) => [i.title, i.position])).toEqual([["Thermae Spa", 0]]);

    await fail("add_idea", { stopId, title: "x", link: "javascript:alert(1)" }, "invalid_input");
    await fail("add_idea", { stopId, title: "" }, "invalid_input");
    await fail("add_idea", { title: "Neither" }, "invalid_input");
    await fail("add_idea", { stopId, placeId, title: "Both" }, "invalid_input");
    await fail("add_idea", { placeId: "nope", title: "x" }, "not_found");
    await fail("add_idea", { stopId: "nope", title: "x" }, "not_found");
    await fail("update_idea", { ideaId: first.ideaId, title: "x" }, "not_found");
    await fail("update_idea", { ideaId: second.ideaId }, "invalid_input");
  });
});

describe("places", () => {
  it("find-or-create: asking for a place twice never makes two", async () => {
    const tripId = await newTrip();
    const base = { tripId, theme: "" };
    const { itinerary: a } = await call("create_itinerary", { ...base, name: "A", stops: [{ placeName: "Bath", nights: 1, description: "Georgian." }] });
    const bath = a.stops[0].placeId;
    const lookups = t.geocoder.queries.length;
    // By name only, ignoring case: the trip's place, without a lookup.
    const { itinerary: b, notices } = await call("create_itinerary", { ...base, name: "B", stops: [{ placeName: "bath", nights: 1, description: "Other." }] });
    expect(b.stops[0]).toMatchObject({ placeId: bath, placeName: "Bath", description: "Georgian." });
    expect(notices).toEqual([expect.stringMatching(/^Bath was already a place of this trip, so its description was kept \(places share one description\); use update_place/)]);
    expect(t.geocoder.queries.length).toBe(lookups);
    // The same coordinates under another name: the same place, and a notice.
    const same = await call("add_stop", { itineraryId: b.id, placeName: "Bath Spa", lat: 51.381061, lon: -2.359009, nights: 1 });
    expect(same.itinerary.stops[1].placeId).toBe(bath);
    expect(same.notices).toEqual([expect.stringMatching(/same spot as "Bath Spa"; use update_place to rename it/)]);
    // The same name a little way off (coordinates from memory): the same place.
    const near = await call("add_stop", { itineraryId: b.id, placeName: "Bath", lat: 51.39, lon: -2.37, nights: 1 });
    expect(near.itinerary.stops[2].placeId).toBe(bath);
    expect(near.notices).toEqual([expect.stringMatching(/^Used the trip's place Bath, 1\.3 km from the coordinates given/)]);
    // The same name far away is another place.
    const far = await call("add_stop", { itineraryId: b.id, placeName: "Bath", lat: 43.91, lon: -69.82, nights: 1 });
    expect(far.itinerary.stops[3].placeId).not.toBe(bath);
    // By id.
    const byId = await call("add_stop", { itineraryId: b.id, placeId: bath, nights: 2, position: 0 });
    expect(byId.itinerary.stops[0]).toMatchObject({ placeId: bath, nights: 2 });
    expect(byId).not.toHaveProperty("notices");

    const places = await call("list_places", { tripId });
    expect(places.places.map((p: Json) => [p.name, p.usedIn.length])).toEqual([["Bath", 5], ["Bath", 1]]);

    const otherTrip = await newTrip();
    const { itinerary: c } = await call("create_itinerary", { tripId: otherTrip, name: "C", theme: "", stops: [] });
    await fail("add_stop", { itineraryId: c.id, placeId: bath, nights: 1 }, "not_found");
    const coords = await fail("add_stop", { itineraryId: b.id, placeId: bath, lat: 1, lon: 1, nights: 1 }, "invalid_input");
    expect(coords.message).toMatch(/use update_place/);
  });

  it("list_places, get_place, create_place, update_place and delete_place", async () => {
    const tripId = await newTrip({ origin: { name: "Ghent" } });
    const { itinerary: a } = await call("create_itinerary", { tripId, name: "A", theme: "", stops: [{ ...YORK, nights: 2, description: "Walls." }, { ...BATH, nights: 1 }] });
    const { itinerary: b } = await call("create_itinerary", { tripId, name: "B", theme: "", stops: [{ placeName: "York", nights: 3 }] });
    const york = a.stops[0].placeId;

    const created = await call("create_place", { tripId, name: "Edinburgh", country: "GB", description: "For later." });
    expect(created.place).toMatchObject({ name: "Edinburgh", lat: 55.95325, description: "For later.", starred: false, usedIn: [], ideas: [], comments: [] });
    const again = await fail("create_place", { tripId, name: "York" }, "conflict");
    expect(again).toMatchObject({ message: "York is already a place of this trip; use update_place to change it.", details: { placeId: york } });

    const starred = await call("update_place", { placeId: york, starred: true });
    expect(starred.place).toMatchObject({ stars: 1, starred: true });
    expect((await call("list_changes", { tripId, limit: 1 })).changes[0].summary).toBe("Gave York 1 star");

    const listed = await call("list_places", { tripId });
    expect(listed.places.map((p: Json) => p.name)).toEqual(["York", "Bath", "Edinburgh"]);
    expect(listed.places[0]).toEqual({
      id: york,
      tripId,
      name: "York",
      lat: YORK.lat,
      lon: YORK.lon,
      description: "Walls.",
      stars: 1,
      starred: true,
      // Given with coordinates: looked up later, in the background.
      region: "",
      country: "",
      ideasCount: 0,
      commentsCount: 0,
      usedIn: [
        { as: "stop", itineraryId: a.id, itineraryName: "A", stopId: a.stops[0].id, nights: 2 },
        { as: "stop", itineraryId: b.id, itineraryName: "B", stopId: b.stops[0].id, nights: 3 },
      ],
      usedAsPort: false,
      image: null,
      imagesPending: false,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect((await call("get_trip", { tripId })).places).toEqual([
      { id: york, name: "York", stars: 1, starred: true, region: "", usedInCount: 2 },
      { id: a.stops[1].placeId, name: "Bath", stars: 0, starred: false, region: "", usedInCount: 1 },
      { id: created.place.id, name: "Edinburgh", stars: 0, starred: false, region: "Scotland", usedInCount: 0 },
    ]);

    // Renaming, moving and describing the place changes every itinerary that uses it.
    const renamed = await call("update_place", { placeId: york, name: "York (centre)", description: "The Minster.", lat: 53.96, lon: -1.08 });
    expect((await call("list_changes", { tripId, limit: 1 })).changes[0].summary).toBe("Updated York: name, description, coordinates");
    expect(renamed.place).toMatchObject({ name: "York (centre)", lat: 53.96, lon: -1.08 });
    for (const id of [a.id, b.id]) {
      const it = await call("get_itinerary", { itineraryId: id });
      expect(it.stops[0]).toMatchObject({ placeName: "York (centre)", lat: 53.96, lon: -1.08, description: "The Minster.", reason: "The Minster.", starred: true });
      expect(it.summary.legs[0].toName).toBe("York (centre)");
    }
    expect((await call("update_place", { placeId: york, name: "York" })).place.name).toBe("York");
    expect((await call("list_changes", { tripId, limit: 1 })).changes[0].summary).toBe("Renamed York (centre) to York");
    // Onto another place's spot: refused.
    await fail("update_place", { placeId: york, lat: BATH.lat, lon: BATH.lon }, "conflict");
    await fail("update_place", { placeId: york, lat: 50 }, "invalid_input");
    await fail("update_place", { placeId: york }, "invalid_input");
    await fail("update_place", { placeId: york, name: " " }, "invalid_input");
    await fail("update_place", { placeId: "nope", starred: true }, "not_found");

    // Deleting: only a place no stop uses.
    const inUse = await fail("delete_place", { placeId: york }, "conflict");
    expect(inUse.message).toBe('York is still used in "A" and "B"; remove it from those itineraries first (remove_stop, or update_stop to use another place).');
    expect(inUse.details).toEqual({ itineraryIds: [a.id, b.id] });
    const deleted = await call("delete_place", { placeId: created.place.id });
    expect(deleted).toEqual({ changeId: expect.any(String), tripId, deletedPlaceId: created.place.id });
    await fail("get_place", { placeId: created.place.id }, "not_found");
    const undone = await call("undo_last_change", { tripId });
    expect(undone).toMatchObject({ restoredPlaceIds: [created.place.id], deletedPlaceIds: [] });
    expect((await call("get_place", { placeId: created.place.id })).description).toBe("For later.");
    await fail("list_places", { tripId: "nope" }, "not_found");
  });

  it("add_place_comment, update_place_comment and remove_place_comment, with the author", async () => {
    const tripId = await newTrip();
    const { itinerary } = await call("create_itinerary", { tripId, name: "A", theme: "", stops: [{ ...BATH, nights: 2 }] });
    const placeId = itinerary.stops[0].placeId;
    const anna = { kind: "person" as const, label: "Anna" };
    const added = await runTool(TOOLS, "add_place_comment", { placeId, text: "  Too busy in August. " }, t.ctx(anna));
    if (!added.ok) throw new Error(JSON.stringify(added.error));
    const { commentId, place } = added.result as Json;
    expect(place.comments).toEqual([
      { id: commentId, author: anna, text: "Too busy in August.", createdAt: expect.any(String), updatedAt: expect.any(String) },
    ]);
    const ai = await runTool(TOOLS, "add_place_comment", { placeId, text: "The spa is open late." }, t.ctx({ kind: "ai", label: "Assistant" }));
    expect(ai.ok).toBe(true);
    const { changes } = await call("list_changes", { tripId, limit: 2 });
    expect(changes.map((c: Json) => c.summary)).toEqual(["Assistant commented on Bath", "Anna commented on Bath"]);
    expect((await call("get_itinerary", { itineraryId: itinerary.id })).stops[0].commentsCount).toBe(2);

    const edited = await call("update_place_comment", { commentId, text: "Busy in August; fine in June." });
    expect(edited.place.comments[0]).toMatchObject({ id: commentId, author: anna, text: "Busy in August; fine in June." });
    expect((await call("list_changes", { tripId, limit: 1 })).changes[0].summary).toBe("Test edited a comment on Bath");
    const removed = await call("remove_place_comment", { commentId });
    expect(removed.place.comments.map((c: Json) => c.text)).toEqual(["The spa is open late."]);

    await call("undo_last_change", { tripId });
    expect((await call("get_place", { placeId })).comments.map((c: Json) => [c.id, c.text])).toEqual([
      [commentId, "Busy in August; fine in June."],
      [expect.any(String), "The spa is open late."],
    ]);
    await fail("add_place_comment", { placeId, text: "   " }, "invalid_input");
    await fail("update_place_comment", { commentId: "nope", text: "x" }, "not_found");
    await fail("remove_place_comment", { commentId: "nope" }, "not_found");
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

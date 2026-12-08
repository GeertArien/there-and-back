// Stars, regions and pictures of places (decision 55), through the tools on
// a real SQLite database with the fake geocoder and the fixture pictures.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FixtureImages } from "../images/fixture.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "../tools/index.js";
import { runTool, type ToolErrorCode } from "../tools/types.js";
import type { TripRefresh } from "./events.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let t: TestServices;
let images: FixtureImages;
const refreshes: TripRefresh[] = [];
const logged: string[] = [];

beforeAll(async () => {
  images = new FixtureImages();
  t = await createTestServices({ images, log: (line) => logged.push(line) });
  t.events.subscribeRefresh((e) => refreshes.push(e));
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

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

/** Waits until the background queue has nothing left, including work that queued more work. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await t.services.background.idle();
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function newTrip(title = "UK"): Promise<string> {
  return (await call("create_trip", { title })).trip.id;
}

const summaries = async (tripId: string) => (await call("list_changes", { tripId })).changes.map((c: Json) => c.summary);

describe("stars", () => {
  it("update_place stars, the old starred form, summaries and undo", async () => {
    const tripId = await newTrip();
    const { place } = await call("create_place", { tripId, name: "Bath" });
    expect(place).toMatchObject({ stars: 0, starred: false });

    expect((await call("update_place", { placeId: place.id, stars: 2 })).place).toMatchObject({ stars: 2, starred: true });
    // starred: true keeps stars a place already has; on none it gives one.
    expect((await call("update_place", { placeId: place.id, starred: true })).place.stars).toBe(2);
    expect((await call("update_place", { placeId: place.id, starred: false })).place).toMatchObject({ stars: 0, starred: false });
    expect((await call("update_place", { placeId: place.id, starred: true })).place.stars).toBe(1);
    // stars wins over starred when both are given.
    expect((await call("update_place", { placeId: place.id, stars: 3, starred: false })).place.stars).toBe(3);
    await call("update_place", { placeId: place.id, stars: 0 });
    await fail("update_place", { placeId: place.id, stars: 4 }, "invalid_input");
    await fail("update_place", { placeId: place.id, stars: 1.5 }, "invalid_input");

    expect((await summaries(tripId)).slice(0, 6)).toEqual([
      "Removed Bath's stars",
      "Gave Bath 3 stars",
      "Gave Bath 1 star",
      "Removed Bath's stars",
      "Updated Bath", // starred: true on a place with 2 stars changes nothing
      "Gave Bath 2 stars",
    ]);

    await call("undo_last_change", { tripId });
    expect((await call("get_place", { placeId: place.id })).stars).toBe(3);
  });

  it("list_places: most stars first, then by name; get_trip's places carry stars and region", async () => {
    const tripId = await newTrip();
    const add = async (name: string, stars: number) => {
      const { place } = await call("create_place", { tripId, name });
      if (stars) await call("update_place", { placeId: place.id, stars });
    };
    await add("York", 1);
    await add("Dover", 0);
    await add("Bath", 1);
    await add("Edinburgh", 3);
    await add("London", 0);
    const { places } = await call("list_places", { tripId });
    expect(places.map((p: Json) => `${p.name} ${p.stars}`)).toEqual(["Edinburgh 3", "Bath 1", "York 1", "Dover 0", "London 0"]);
    const trip = await call("get_trip", { tripId });
    expect(trip.places[0]).toEqual({ id: expect.any(String), name: "Edinburgh", stars: 3, starred: true, region: "Scotland", usedInCount: 0 });
  });
});

describe("regions", () => {
  it("come from the lookup by name; typed by hand they stay until the place moves", async () => {
    const tripId = await newTrip();
    const { place } = await call("create_place", { tripId, name: "Edinburgh" });
    expect(place).toMatchObject({ region: "Scotland", country: "United Kingdom" });

    const manual = await call("update_place", { placeId: place.id, region: "Lothian" });
    expect(manual.place).toMatchObject({ region: "Lothian", country: "United Kingdom" });
    expect((await summaries(tripId))[0]).toBe("Put Edinburgh in Lothian, United Kingdom");
    await fail("update_place", { placeId: place.id, region: null, country: "Scotland" }, "invalid_input");

    // Renaming or describing it keeps the typed region.
    expect((await call("update_place", { placeId: place.id, description: "Festival city" })).place.region).toBe("Lothian");

    // Moving it (with nothing typed in the same call) puts it back to be looked up.
    const moved = await call("update_place", { placeId: place.id, lat: 55.95, lon: -3.19 });
    expect(moved.place).toMatchObject({ region: "", country: "" });
    // Moving and typing in one call keeps what was typed.
    const both = await call("update_place", { placeId: place.id, lat: 55.951, lon: -3.191, region: "Midlothian", country: "Scotland" });
    expect(both.place).toMatchObject({ region: "Midlothian", country: "Scotland" });

    // Undo goes back to the typed value before.
    await call("undo_last_change", { tripId });
    expect((await call("get_place", { placeId: place.id })).region).toBe("");
  });

  it("are filled in the background for coordinates typed in, without a change or a change event", async () => {
    const tripId = await newTrip("Background");
    // Coordinates given: no lookup by name, so no region yet.
    const { place } = await call("create_place", { tripId, name: "Our cottage", lat: 51.4, lon: -2.4 });
    expect(place).toMatchObject({ region: "", country: "" });
    // At sea: the lookup finds nothing, and that is an answer too.
    const { place: sea } = await call("create_place", { tripId, name: "Ferry", lat: 49.5, lon: -8.5 });
    // Typed by hand before the fill: the fill leaves it.
    const { place: typed } = await call("create_place", { tripId, name: "Barn", lat: 51.45, lon: -2.5 });
    await call("update_place", { placeId: typed.id, region: "Somerset" });

    const changesBefore = (await summaries(tripId)).length;
    const eventsBefore = t.emitted.length;
    refreshes.length = 0;
    await t.services.background.start();
    await settle();

    expect((await call("get_place", { placeId: place.id }))).toMatchObject({ region: "England", country: "United Kingdom" });
    expect((await call("get_place", { placeId: sea.id }))).toMatchObject({ region: "", country: "" });
    expect((await call("get_place", { placeId: typed.id })).region).toBe("Somerset");
    expect((await summaries(tripId)).length).toBe(changesBefore);
    expect(t.emitted.length).toBe(eventsBefore);
    expect(refreshes).toContainEqual({ tripId, reason: "place-details" });
    // The sea was asked once and not again.
    const asked = t.geocoder.reverses.filter((r) => r === "49.5,-8.5").length;
    await call("update_place", { placeId: sea.id, description: "x" });
    await settle();
    expect(t.geocoder.reverses.filter((r) => r === "49.5,-8.5").length).toBe(asked);

    // A place moved while the server runs is filled again.
    await call("update_place", { placeId: place.id, lat: 55.9, lon: -3.2 });
    await settle();
    expect((await call("get_place", { placeId: place.id })).region).toBe("Scotland");

    // null asks for the lookup again; a mutation never fails on it.
    t.geocoder.unavailable = true;
    try {
      const reset = await call("update_place", { placeId: typed.id, region: null });
      expect(reset.place.region).toBe("");
      await settle();
      expect((await call("get_place", { placeId: typed.id })).region).toBe("");
      expect(logged.some((l) => l.includes("no region for Barn"))).toBe(true);
    } finally {
      t.geocoder.unavailable = false;
    }
  });
});

describe("pictures", () => {
  it("arrive in the background; reads never wait and say imagesPending until then", async () => {
    // The queue already runs (started above); a fresh place is pending until its lookup lands.
    const tripId = await newTrip("Pictures");
    refreshes.length = 0;
    // St Ives: no earlier test or start-up scan has looked it up.
    const { place } = await call("create_place", { tripId, name: "St Ives" });
    // Almost always still pending here; the instant fixture lookup, queued by
    // the change event, can win the race with this read, so either is fine.
    expect(place.imagesPending).toBe(place.images.length === 0);
    await settle();
    expect(refreshes).toContainEqual({ tripId, reason: "place-details" });

    const detail = await call("get_place", { placeId: place.id });
    expect(detail.imagesPending).toBe(false);
    expect(detail.images.map((i: Json) => i.title)).toEqual(["Porthmeor Beach", "St Ives harbour", "Tate St Ives"]);
    expect(detail.images[0]).toEqual({
      url: expect.stringMatching(/^data:image\/svg\+xml,/),
      thumbUrl: expect.stringMatching(/^data:image\/svg\+xml,/),
      width: 1280,
      height: 853,
      title: "Porthmeor Beach",
      credit: "Fixture photographer 1",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
      sourcePageUrl: "https://fixture-images.invalid/Porthmeor_Beach",
    });
    const { places } = await call("list_places", { tripId });
    expect(places[0].image).toEqual({
      url: detail.images[0].url,
      thumbUrl: detail.images[0].thumbUrl,
      width: 1280,
      height: 853,
      credit: "Fixture photographer 1",
      license: "CC BY-SA 4.0",
      sourcePageUrl: "https://fixture-images.invalid/Porthmeor_Beach",
    });

    // The cache is shared: the same place in another trip asks nothing.
    const asked = images.queries.length;
    const other = await newTrip("Other");
    const again = await call("create_place", { tripId: other, name: "St Ives" });
    expect(again.place.imagesPending).toBe(false);
    expect(again.place.images).toHaveLength(3);
    await settle();
    expect(images.queries.length).toBe(asked);

    // Nothing found is cached too: not pending, not asked again.
    const { place: cottage } = await call("create_place", { tripId, name: "Our cottage", lat: 51.4, lon: -2.4 });
    await settle();
    expect(await call("get_place", { placeId: cottage.id })).toMatchObject({ images: [], image: null, imagesPending: false });
  });

  it("hidden pictures and the cover go through the change log, only among the offered ones", async () => {
    const tripId = await newTrip("Choice");
    const { place } = await call("create_place", { tripId, name: "York" });
    await settle();
    const offered = (await call("get_place", { placeId: place.id })).images.map((i: Json) => i.url);
    expect(offered).toHaveLength(3);
    const [minster, shambles, walls] = offered;

    const covered = await call("update_place", { placeId: place.id, coverImageUrl: walls });
    expect(covered.place.coverImageUrl).toBe(walls);
    expect(covered.place.images.map((i: Json) => i.url)).toEqual([walls, minster, shambles]);
    expect(covered.place.image.url).toBe(walls);

    const hidden = await call("update_place", { placeId: place.id, hiddenImageUrls: [minster] });
    expect(hidden.place.images.map((i: Json) => i.url)).toEqual([walls, shambles]);
    expect(hidden.place.hiddenImages.map((i: Json) => i.url)).toEqual([minster]);
    expect((await summaries(tripId)).slice(0, 2)).toEqual(["Hid a picture of York", "Chose a cover picture for York"]);

    // Outside URLs, and a hidden picture as the cover, are refused.
    const err = await fail("update_place", { placeId: place.id, coverImageUrl: "https://evil.example/x.jpg" }, "invalid_input");
    expect(err.details).toEqual({ url: "https://evil.example/x.jpg" });
    await fail("update_place", { placeId: place.id, hiddenImageUrls: [minster, "https://evil.example/x.jpg"] }, "invalid_input");
    await fail("update_place", { placeId: place.id, coverImageUrl: minster }, "invalid_input");
    await fail("update_place", { placeId: place.id, coverImageUrl: shambles, hiddenImageUrls: [shambles] }, "invalid_input");

    await call("undo_last_change", { tripId });
    const undone = await call("get_place", { placeId: place.id });
    expect(undone.hiddenImages).toEqual([]);
    expect(undone.coverImageUrl).toBe(walls);
    await call("undo_last_change", { tripId });
    expect((await call("get_place", { placeId: place.id })).coverImageUrl).toBeNull();

    // Showing them all again.
    await call("update_place", { placeId: place.id, hiddenImageUrls: [minster, shambles] });
    const shown = await call("update_place", { placeId: place.id, hiddenImageUrls: [] });
    expect(shown.place.images).toHaveLength(3);
    expect((await summaries(tripId))[0]).toBe("Showed 2 hidden pictures of York again");
  });

  it("itineraries and trips carry derived pictures: per stop, per itinerary, compact thumbs, the trip's cover", async () => {
    const tripId = await newTrip("Route");
    await call("create_place", { tripId, name: "Edinburgh" }).then(({ place }) => call("update_place", { placeId: place.id, stars: 3 }));
    const { itinerary } = await call("create_itinerary", {
      tripId,
      name: "North",
      theme: "",
      stops: [
        { placeName: "York", lat: 53.95996, lon: -1.08729, nights: 2 },
        { placeName: "Our cottage", lat: 54.2, lon: -1.5, nights: 1 },
        { placeName: "Bath", lat: 51.38106, lon: -2.35901, nights: 2 },
        { placeName: "York", lat: 53.95996, lon: -1.08729, nights: 1 },
      ],
    });
    await settle();
    const view = await call("get_itinerary", { itineraryId: itinerary.id });
    expect(view.stops.map((s: Json) => s.image?.credit ?? null)).toEqual([
      "Fixture photographer 1",
      null,
      "Fixture photographer 1",
      "Fixture photographer 1",
    ]);
    expect(view.stops[0]).toMatchObject({ stars: 0, starred: false, region: "England", imagesPending: false });
    // Each place once, in route order, places without a picture left out.
    expect(view.images.map((i: Json) => i.placeName)).toEqual(["York", "Bath"]);
    expect(view.images[0]).toMatchObject({ placeId: view.stops[0].placeId, thumbUrl: expect.any(String) });

    const { itineraries } = await call("list_itineraries", { tripId });
    expect(itineraries[0].images.map((i: Json) => i.placeName)).toEqual(["York", "Bath"]);

    // Not chosen: the starred places first, then the rest.
    expect((await call("get_trip", { tripId })).cover.map((i: Json) => i.placeName)).toEqual(["Edinburgh", "Bath", "York"]);
    await call("choose_itinerary", { itineraryId: itinerary.id });
    const trip = await call("get_trip", { tripId });
    expect(trip.cover.map((i: Json) => i.placeName)).toEqual(["York", "Bath", "Edinburgh"]);
    const listed = (await call("list_trips", {})).trips.find((x: Json) => x.id === tripId);
    expect(listed.cover).toEqual(trip.cover);
  });

  it("refresh_place_images looks them up again, without a change", async () => {
    const tripId = await newTrip("Refresh");
    const { place } = await call("create_place", { tripId, name: "Whitby", lat: 54.48662, lon: -0.61359 });
    await settle();
    const asked = images.queries.length;
    const before = (await summaries(tripId)).length;
    const refreshed = await call("refresh_place_images", { placeId: place.id });
    // The place as get_place gives it; imagesPending is true unless the
    // (instant) fixture lookup already landed, which is a race here.
    expect(refreshed).toMatchObject({ id: place.id, name: "Whitby" });
    expect(refreshed.changeId).toBeUndefined();
    await settle();
    expect(images.queries.length).toBe(asked + 1);
    expect((await call("get_place", { placeId: place.id })).images).toHaveLength(2);
    expect((await summaries(tripId)).length).toBe(before);
    await fail("refresh_place_images", { placeId: "nope" }, "not_found");
  });
});

describe("without a picture provider", () => {
  it("places have no pictures and are never pending; refresh answers unavailable", async () => {
    const plain = await createTestServices();
    try {
      const ctx = plain.ctx();
      const run = (name: string, input: unknown) => runTool(TOOLS, name, input, ctx);
      const trip: Json = await run("create_trip", { title: "Plain" });
      const created: Json = await run("create_place", { tripId: trip.result.trip.id, name: "Bath" });
      expect(created.result.place).toMatchObject({ images: [], image: null, imagesPending: false });
      const refreshed: Json = await run("refresh_place_images", { placeId: created.result.place.id });
      expect(refreshed.ok).toBe(false);
      expect(refreshed.error.code).toBe("unavailable");
    } finally {
      await plain.cleanup();
    }
  });
});

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { estimateRoute, FixtureGeocoder, FixtureRouting, loadGeoFixture } from "./fixture.js";
import { greatCircleMeters } from "./math.js";
import { decodePolyline } from "./polyline.js";

const uk = loadGeoFixture();
const ANTWERP = { lat: 51.22111, lon: 4.39971 };
const CANTERBURY = { lat: 51.28003, lon: 1.08025 };

/** Loads a fixture written as JSON, the way GEO_FIXTURE_PATH files are. */
function loadGeoFixtureFrom(json: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "tab-fixture-")), "geo.json");
  writeFileSync(path, JSON.stringify(json));
  return loadGeoFixture(path);
}

describe("the shipped UK fixture", () => {
  it("has the origin, ~30 places and real routes with geometry", () => {
    expect(uk.places.length).toBeGreaterThanOrEqual(26);
    expect(uk.routes.length).toBeGreaterThan(100);
    expect(uk.routes.every((r) => r.result === null || r.result.geometry)).toBe(true);
  });
});

describe("FixtureGeocoder", () => {
  const geocoder = new FixtureGeocoder(uk);

  it("answers a recorded query, case and spacing aside", async () => {
    const [first] = await geocoder.search("  canterbury ");
    expect(first).toMatchObject({ name: "Canterbury", lat: CANTERBURY.lat, lon: CANTERBURY.lon, country: "GB" });
  });

  it("finds a place by its name when the recorded query was longer", async () => {
    const [durham] = await geocoder.search("Durham");
    expect(durham).toMatchObject({ name: "Durham", country: "GB" });
    expect(durham!.lat).toBeCloseTo(54.777, 2);
  });

  it("applies the country hint and the limit", async () => {
    expect(await geocoder.search("Antwerp", { country: "GB" })).toEqual([]);
    expect((await geocoder.search("Antwerp", { country: "be" }))[0]).toMatchObject({ name: "Antwerp", country: "BE" });
    expect(await geocoder.search("Antwerp", { limit: 1 })).toHaveLength(1);
  });

  it("returns an empty list for unknown places", async () => {
    expect(await geocoder.search("Atlantis")).toEqual([]);
    expect(await geocoder.search("")).toEqual([]);
  });

  it("carries region and country, also in reverse (the nearest recorded place; null at sea)", async () => {
    expect((await geocoder.search("Edinburgh"))[0]).toMatchObject({ region: "Scotland", countryName: "United Kingdom" });
    expect((await geocoder.search("Antwerp", { country: "be" }))[0]).toMatchObject({ countryName: "Belgium" });
    // A few km outside Bath.
    expect(await geocoder.reverse(51.40, -2.40)).toMatchObject({ name: "Bath", region: "England", countryName: "United Kingdom" });
    expect(await geocoder.reverse(49.5, -8.5)).toBeNull();
  });
});

describe("FixtureRouting", () => {
  const routing = new FixtureRouting(uk);

  it("answers recorded pairs with the recorded figures", async () => {
    const leg = await routing.route(ANTWERP, CANTERBURY, "driving");
    const recorded = uk.routes.find(
      (r) => r.from.lat === ANTWERP.lat && r.from.lon === ANTWERP.lon && r.to.lat === CANTERBURY.lat,
    )!.result!;
    expect(leg).toEqual(recorded);
    // Real OSRM figures: Antwerp to Canterbury including the Channel crossing.
    expect(leg!.distanceMeters / 1000).toBeGreaterThan(250);
    expect(leg!.distanceMeters / 1000).toBeLessThan(350);
    // ... of which the Channel Tunnel is a crossing, not driving.
    expect(leg!.crossings).toEqual([{ kind: "train", name: "Le Shuttle", distanceMeters: 58_480.5, durationSeconds: 2114.8 }]);
  });

  it("has ferry legs for tests and demos, and every recorded route knows its crossings", async () => {
    expect(uk.routes.every((r) => r.result === null || Array.isArray(r.result.crossings))).toBe(true);
    const [portsmouth] = await new FixtureGeocoder(uk).search("Portsmouth");
    const [ryde] = await new FixtureGeocoder(uk).search("Ryde, Isle of Wight");
    const leg = await routing.route(portsmouth!, ryde!, "driving");
    expect(leg!.crossings).toMatchObject([{ kind: "ferry", name: "Wightlink: Fishbourne - Portsmouth" }]);
    const [oban] = await new FixtureGeocoder(uk).search("Oban");
    const [craignure] = await new FixtureGeocoder(uk).search("Craignure");
    expect((await routing.route(oban!, craignure!, "driving"))!.crossings).toHaveLength(2);
  });

  it("estimates unrecorded pairs: great circle × 1.3 at 75 km/h, straight line", async () => {
    const from = { lat: 52, lon: 0 };
    const to = { lat: 53, lon: 0 };
    const leg = await routing.route(from, to, "driving");
    const expectedMeters = Math.round(greatCircleMeters(from, to) * 1.3);
    expect(leg!.distanceMeters).toBe(expectedMeters);
    expect(leg!.durationSeconds).toBe(Math.round(expectedMeters / (75_000 / 3600)));
    expect(decodePolyline(leg!.geometry!)).toEqual([from, to]);
    // A straight line may cross the sea: whether it has crossings is unknown.
    expect(leg!.crossings).toBeNull();
  });

  it("reads a fixture recorded before crossings as 'crossings unknown'", async () => {
    const old = loadGeoFixtureFrom({
      places: [],
      routes: [{ profile: "driving", from: ANTWERP, to: CANTERBURY, result: { distanceMeters: 1, durationSeconds: 1, geometry: null } }],
    });
    expect((await new FixtureRouting(old).route(ANTWERP, CANTERBURY, "driving"))!.crossings).toBeNull();
  });

  it("is deterministic, also across instances", async () => {
    const from = { lat: 50.123456, lon: -4.98765 };
    const to = { lat: 55.5, lon: -2.1 };
    const a = await routing.route(from, to, "driving");
    const b = await new FixtureRouting(uk).route(from, to, "driving");
    expect(a).toEqual(b);
    expect(a).toEqual(estimateRoute(from, to, "driving"));
  });

  it("estimates cycling legs at a cycling speed", async () => {
    const leg = await routing.route({ lat: 52, lon: 0 }, { lat: 52.5, lon: 0 }, "cycling");
    expect(leg!.durationSeconds).toBe(Math.round(leg!.distanceMeters / (18_000 / 3600)));
  });

  it("answers null for a recorded 'no route'", async () => {
    const routing = new FixtureRouting({
      places: [],
      routes: [{ profile: "driving", from: { lat: 19.6, lon: -155.5 }, to: { lat: 34, lon: -118.2 }, result: null }],
    });
    expect(await routing.route({ lat: 19.6, lon: -155.5 }, { lat: 34, lon: -118.2 }, "driving")).toBeNull();
  });
});

describe("loadGeoFixture", () => {
  it("explains a missing or invalid file", () => {
    expect(() => loadGeoFixture("/nonexistent/geo.json")).toThrow(/Set GEO_FIXTURE_PATH/);
    const dir = mkdtempSync(join(tmpdir(), "tab-fixture-"));
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ places: "no" }));
    expect(() => loadGeoFixture(join(dir, "bad.json"))).toThrow(/is not valid/);
    writeFileSync(join(dir, "broken.json"), "{");
    expect(() => loadGeoFixture(join(dir, "broken.json"))).toThrow(/is not JSON/);
  });
});

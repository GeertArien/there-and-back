// Itineraries without chosen connections must read exactly as they did
// before connections existed (decision 59). The figures below were recorded
// from the code before that change (`UPDATE_BASELINE=1` writes them again)
// and every field they have must still be there with the same value; fields
// added since are allowed and checked to be neutral elsewhere.
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FixtureGeocoder, FixtureRouting, loadGeoFixture } from "../geo/fixture.js";
import { InMemoryLegCacheRepository } from "../geo/leg-cache.js";
import { CachedLegService } from "../geo/leg-service.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import type { Actor } from "../tools/types.js";

const BASELINE = new URL("./fixtures/itinerary-baseline.json", import.meta.url);
const me: Actor = { kind: "person", label: "Test" };
const fixture = loadGeoFixture();

let real: TestServices;
let fake: TestServices;

beforeAll(async () => {
  real = await createTestServices({
    geocoder: new FixtureGeocoder(fixture),
    legs: new CachedLegService(new FixtureRouting(fixture), new InMemoryLegCacheRepository()),
  });
  fake = await createTestServices();
}, 60_000);

afterAll(async () => {
  await real?.cleanup();
  await fake?.cleanup();
});

type Brief = Parameters<TestServices["services"]["trips"]["updateBrief"]>[2];
type StopIn = { placeName: string; nights: number; lat?: number; lon?: number };

/** The view with ids replaced by stable names, so two runs compare. */
function normalise(view: unknown): unknown {
  const names = new Map<string, string>();
  const json = JSON.stringify(view);
  return JSON.parse(json, (key, value) => {
    if (typeof value === "string" && /^c[a-z0-9]{20,}$/.test(value)) {
      if (!names.has(value)) names.set(value, `id${names.size}`);
      return names.get(value);
    }
    if (key === "createdAt") return "<date>";
    return value;
  });
}

async function scenario(t: TestServices, brief: Brief, stops: StopIn[]) {
  const { trip } = await t.services.trips.create(me, { title: "Baseline", ...brief });
  const { itinerary } = await t.services.itineraries.create(me, { tripId: trip.id, name: "A", theme: "", stops });
  const view = await t.services.itineraries.get(itinerary.id, { includeGeometry: true });
  return normalise({ stops: view.stops, summary: view.summary, violations: view.violations });
}

/** Every key of `expected` is in `actual` with the same value; `actual` may have more keys. */
function expectSuperset(actual: unknown, expected: unknown, path = "$"): void {
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), path).toBe(true);
    expect((actual as unknown[]).length, `${path}.length`).toBe(expected.length);
    expected.forEach((e, i) => expectSuperset((actual as unknown[])[i], e, `${path}[${i}]`));
    return;
  }
  if (typeof expected === "object" && expected !== null) {
    expect(typeof actual, path).toBe("object");
    for (const [k, v] of Object.entries(expected)) expectSuperset((actual as Record<string, unknown>)[k], v, `${path}.${k}`);
    return;
  }
  expect(actual, path).toEqual(expected);
}

async function cases(): Promise<Record<string, unknown>> {
  const ANTWERP = { name: "Antwerp" };
  const out: Record<string, unknown> = {};
  // Recorded routes, with the Channel Tunnel, a too-long day, an estimated
  // (unrecorded) leg and a nights mismatch.
  out.uk = await scenario(
    real,
    { origin: ANTWERP, startDate: "2027-07-01", totalNights: 14, maxDriveHoursPerLeg: 4 },
    [
      { placeName: "Canterbury", nights: 2 },
      { placeName: "Bath", nights: 3 },
      { placeName: "York", nights: 2 },
      { placeName: "Edinburgh", nights: 3 },
      { placeName: "Oban", nights: 1 },
      { placeName: "Craignure", nights: 1 },
    ],
  );
  out.noOrigin = await scenario(real, { totalNights: 4 }, [
    { placeName: "York", nights: 2 },
    { placeName: "Durham, County Durham", nights: 1 },
    { placeName: "Alnwick", nights: 1 },
  ]);
  out.oneStopNoOrigin = await scenario(real, {}, [{ placeName: "Bath", nights: 2 }]);
  out.empty = await scenario(real, { origin: ANTWERP }, []);
  out.cycling = await scenario(real, { origin: ANTWERP, transportMode: "bicycle", maxDriveHoursPerLeg: 6 }, [
    { placeName: "Canterbury", nights: 1 },
  ]);

  // Fake legs: an unroutable pair and an unavailable service.
  const A = { placeName: "Ghent", lat: 51.05434, lon: 3.71742 };
  const B = { placeName: "Lille", lat: 50.62925, lon: 3.05726 };
  fake.legs.setUnroutable({ lat: A.lat, lon: A.lon }, { lat: B.lat, lon: B.lon });
  out.unroutable = await scenario(fake, { maxDriveHoursPerLeg: 1, totalNights: 2 }, [
    { ...A, nights: 1 },
    { ...B, nights: 1 },
  ]);
  fake.legs.unavailable = true;
  out.unavailable = await scenario(fake, { origin: { name: "Brussels", lat: 50.85045, lon: 4.34878 } }, [{ ...B, nights: 1 }]);
  fake.legs.unavailable = false;
  return out;
}

describe("itineraries without connections", () => {
  it("read exactly as before connections existed", async () => {
    const actual = await cases();
    if (process.env.UPDATE_BASELINE === "1") {
      writeFileSync(BASELINE, JSON.stringify(actual, null, 2) + "\n");
    }
    const expected = JSON.parse(readFileSync(BASELINE, "utf8")) as Record<string, unknown>;
    expectSuperset(actual, expected);
  });
});

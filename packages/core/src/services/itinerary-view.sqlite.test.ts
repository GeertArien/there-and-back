// Derived dates, legs, the summary and the validators, on a real database
// with the fake LegService (whose figures the tests can work out exactly).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LatLon } from "../geo/types.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import type { Actor } from "../tools/types.js";
import type { ItineraryValidator } from "./validation.js";
import { VALIDATORS } from "./validation.js";

const me: Actor = { kind: "person", label: "Test" };
const GHENT = { name: "Ghent", lat: 51.05434, lon: 3.71742 };
const BATH = { placeName: "Bath", lat: 51.38106, lon: -2.35901 };
const YORK = { placeName: "York", lat: 53.95996, lon: -1.08729 };
const EDINBURGH = { placeName: "Edinburgh", lat: 55.95325, lon: -3.18827 };

let t: TestServices;

beforeAll(async () => {
  t = await createTestServices();
}, 60_000);

afterAll(async () => {
  await t?.cleanup();
});

async function trip(brief: Parameters<TestServices["services"]["trips"]["updateBrief"]>[2] = {}) {
  const { trip } = await t.services.trips.create(me, { title: "T", ...brief });
  return trip.id;
}

async function itinerary(tripId: string, stops: Array<{ placeName: string; lat: number; lon: number; nights: number }>) {
  const { itinerary } = await t.services.itineraries.create(me, { tripId, name: "A", theme: "", stops });
  return itinerary;
}

const at = (p: { lat: number; lon: number }): LatLon => ({ lat: p.lat, lon: p.lon });
const minutesBetween = (a: LatLon, b: LatLon, profile: "driving" | "cycling" = "driving") =>
  Math.round(t.legs.route(a, b, profile)!.durationSeconds / 60);
const kmBetween = (a: LatLon, b: LatLon) => Math.round(t.legs.route(a, b, "driving")!.distanceMeters / 100) / 10;

describe("dates", () => {
  it("derives arrival and departure per stop and the end date from the start date", async () => {
    const tripId = await trip({ startDate: "2027-06-29", totalNights: 6 });
    const it = await itinerary(tripId, [
      { ...BATH, nights: 2 },
      { ...YORK, nights: 3 },
      { ...EDINBURGH, nights: 1 },
    ]);
    expect(it.stops.map((s) => [s.arrivalDate, s.departureDate])).toEqual([
      ["2027-06-29", "2027-07-01"],
      ["2027-07-01", "2027-07-04"],
      ["2027-07-04", "2027-07-05"],
    ]);
    expect(it.summary.endDate).toBe("2027-07-05");
    expect(it.summary.totalNights).toBe(6);
  });

  it("leaves dates null without a start date", async () => {
    const it = await itinerary(await trip(), [{ ...BATH, nights: 2 }]);
    expect(it.stops[0]).toMatchObject({ arrivalDate: null, departureDate: null });
    expect(it.summary.endDate).toBeNull();
  });
});

describe("legs and summary", () => {
  it("goes origin → stops → origin, with totals and the longest leg from the LegService", async () => {
    const tripId = await trip({ origin: GHENT });
    const it = await itinerary(tripId, [
      { ...BATH, nights: 1 },
      { ...YORK, nights: 1 },
    ]);
    const legs = it.summary.legs;
    expect(legs.map((l) => [l.index, l.fromName, l.toName, l.fromStopId, l.toStopId])).toEqual([
      [0, "Ghent", "Bath", null, it.stops[0]!.id],
      [1, "Bath", "York", it.stops[0]!.id, it.stops[1]!.id],
      [2, "York", "Ghent", it.stops[1]!.id, null],
    ]);
    const expected = [
      minutesBetween(at(GHENT), at(BATH)),
      minutesBetween(at(BATH), at(YORK)),
      minutesBetween(at(YORK), at(GHENT)),
    ];
    expect(legs.map((l) => l.durationMinutes)).toEqual(expected);
    expect(legs[1]!.distanceKm).toBe(kmBetween(at(BATH), at(YORK)));
    expect(it.summary.totalDurationMinutes).toBe(expected.reduce((a, b) => a + b, 0));
    expect(it.summary.totalDistanceKm).toBeCloseTo(legs.reduce((a, l) => a + l.distanceKm!, 0), 5);
    const longest = Math.max(...expected);
    expect(it.summary.longestLeg).toEqual({ index: expected.indexOf(longest), durationMinutes: longest });
    expect(legs.every((l) => l.geometry === null)).toBe(true);
  });

  it("without an origin only the legs between stops count", async () => {
    const it = await itinerary(await trip(), [
      { ...BATH, nights: 1 },
      { ...YORK, nights: 1 },
    ]);
    expect(it.summary.legs.map((l) => [l.fromName, l.toName])).toEqual([["Bath", "York"]]);
  });

  it("asks for the cycling profile on a bicycle trip", async () => {
    const tripId = await trip({ transportMode: "bicycle" });
    const it = await itinerary(tripId, [
      { ...BATH, nights: 1 },
      { ...YORK, nights: 1 },
    ]);
    expect(t.legs.calls.at(-1)!.profile).toBe("cycling");
    expect(it.summary.legs[0]!.durationMinutes).toBe(minutesBetween(at(BATH), at(YORK), "cycling"));
  });
});

describe("violations", () => {
  const codes = (vs: { code: string }[]) => vs.map((v) => v.code).sort();

  it("a fully specified trip that fits has none", async () => {
    const tripId = await trip({ origin: GHENT, totalNights: 3, maxDriveHoursPerLeg: 10 });
    const it = await itinerary(tripId, [
      { ...BATH, nights: 1 },
      { ...YORK, nights: 2 },
    ]);
    expect(it.violations).toEqual([]);
  });

  it("no_stops, origin_missing and total_nights_missing", async () => {
    const it = await itinerary(await trip(), []);
    expect(codes(it.violations)).toEqual(["no_stops", "origin_missing", "total_nights_missing"]);
    const noStops = it.violations.find((v) => v.code === "no_stops")!;
    expect(noStops.severity).toBe("error");
    expect(it.violations.find((v) => v.code === "origin_missing")!.severity).toBe("warning");
    expect(it.violations.find((v) => v.code === "total_nights_missing")!.severity).toBe("warning");
  });

  it("nights_total_mismatch with expected and actual", async () => {
    const tripId = await trip({ origin: GHENT, totalNights: 21 });
    const it = await itinerary(tripId, [
      { ...BATH, nights: 10 },
      { ...YORK, nights: 9 },
    ]);
    const v = it.violations.find((x) => x.code === "nights_total_mismatch")!;
    expect(v).toMatchObject({ severity: "error", details: { expected: 21, actual: 19 } });
    expect(v.message).toMatch(/19 nights.*21.*add 2 nights/);
  });

  it("leg_too_long names the leg with actual and allowed minutes", async () => {
    // Bath → York is about 3h with the fake; Ghent legs are longer.
    const tripId = await trip({ origin: GHENT, totalNights: 2, maxDriveHoursPerLeg: 2 });
    const it = await itinerary(tripId, [
      { ...BATH, nights: 1 },
      { ...YORK, nights: 1 },
    ]);
    const tooLong = it.violations.filter((v) => v.code === "leg_too_long");
    expect(tooLong.map((v) => v.legIndex)).toEqual([0, 1, 2]);
    expect(tooLong[1]).toMatchObject({
      severity: "error",
      stopId: it.stops[1]!.id,
      details: {
        leg: { index: 1, fromName: "Bath", toName: "York" },
        actualMinutes: minutesBetween(at(BATH), at(YORK)),
        allowedMinutes: 120,
      },
    });
    expect(tooLong[1]!.message).toMatch(/Bath to York.*120-minute/);
  });

  it("leg_unroutable for a leg without a route", async () => {
    t.legs.setUnroutable(at(BATH), at(EDINBURGH));
    const tripId = await trip({ totalNights: 2 });
    const it = await itinerary(tripId, [
      { ...BATH, nights: 1 },
      { ...EDINBURGH, nights: 1 },
    ]);
    const v = it.violations.find((x) => x.code === "leg_unroutable")!;
    expect(v).toMatchObject({ severity: "error", legIndex: 0, stopId: it.stops[1]!.id });
    expect(it.summary.totalDistanceKm).toBeNull();
    expect(it.summary.longestLeg).toBeNull();
  });
});

describe("routing unavailable", () => {
  it("reads and mutations still work, with null figures and a warning", async () => {
    const tripId = await trip({ origin: GHENT, totalNights: 2, maxDriveHoursPerLeg: 1 });
    t.legs.unavailable = true;
    try {
      const it = await itinerary(tripId, [
        { ...BATH, nights: 1 },
        { ...YORK, nights: 1 },
      ]);
      expect(it.summary.legs).toHaveLength(3);
      expect(it.summary.legs.every((l) => l.distanceKm === null && l.durationMinutes === null)).toBe(true);
      expect(it.summary.totalDistanceKm).toBeNull();
      expect(it.summary.totalDurationMinutes).toBeNull();
      expect(it.violations.map((v) => v.code)).toEqual(["routing_unavailable"]);
      expect(it.violations[0]!.severity).toBe("warning");

      const moved = await t.services.stops.move(me, it.stops[1]!.id, { position: 0 });
      expect(moved.itinerary.stops.map((s) => s.placeName)).toEqual(["York", "Bath"]);
    } finally {
      t.legs.unavailable = false;
    }
  });
});

describe("custom validators", () => {
  let custom: TestServices;
  const tooManyStops: ItineraryValidator = ({ stops }) =>
    stops.length > 1
      ? [{ code: "too_many_stops", severity: "warning", message: "Fewer stops, please." }]
      : [];

  beforeAll(async () => {
    custom = await createTestServices({ validators: [...VALIDATORS, tooManyStops] });
  }, 60_000);
  afterAll(async () => {
    await custom?.cleanup();
  });

  it("an appended validator shows up next to the built-in ones", async () => {
    const { trip: tr } = await custom.services.trips.create(me, { title: "T", totalNights: 2, origin: GHENT });
    const { itinerary: it } = await custom.services.itineraries.create(me, {
      tripId: tr.id,
      name: "A",
      theme: "",
      stops: [
        { ...BATH, nights: 1 },
        { ...YORK, nights: 1 },
      ],
    });
    expect(it.violations).toEqual([{ code: "too_many_stops", severity: "warning", message: "Fewer stops, please." }]);
  });
});

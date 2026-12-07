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
    expect(it.summary.longestLeg).toEqual({ index: expected.indexOf(longest), durationMinutes: longest, drivingMinutes: longest });
    // All driving: the driving figures are the totals, and there are no crossings.
    expect(legs.every((l) => l.crossings?.length === 0 && l.drivingMinutes === l.durationMinutes && l.drivingDistanceKm === l.distanceKm)).toBe(true);
    expect(it.summary).toMatchObject({
      totalDrivingDistanceKm: it.summary.totalDistanceKm,
      totalDrivingMinutes: it.summary.totalDurationMinutes,
      totalCrossingDistanceKm: 0,
      totalCrossingMinutes: 0,
      crossingsCount: 0,
    });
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

describe("crossings", () => {
  // Places of their own, so the crossings set here touch no other test.
  const CALAIS = { name: "Calais", lat: 50.95129, lon: 1.85869 };
  const DOVER = { placeName: "Dover", lat: 51.12598, lon: 1.31257 };
  const HOLYHEAD = { placeName: "Holyhead", lat: 53.30937, lon: -4.63252 };
  const DUBLIN = { placeName: "Dublin", lat: 53.34981, lon: -6.26031 };
  // Real figures from the OSRM demo server: Le Shuttle and Holyhead–Dublin.
  const tunnel = { kind: "train" as const, distanceMeters: 58_480.5, durationSeconds: 2114.8, name: "Le Shuttle" };
  const irishSea = { kind: "ferry" as const, distanceMeters: 109_865, durationSeconds: 11_700, name: "Dublin - Holyhead" };
  const tenthsOf = (km: number | null) => Math.round(km! * 10);

  it("splits each leg and the totals into driving and crossings, adding up exactly", async () => {
    t.legs.setCrossings(at(CALAIS), at(DOVER), [tunnel]);
    t.legs.setCrossings(at(HOLYHEAD), at(DUBLIN), [irishSea]);
    const tripId = await trip({ origin: CALAIS, totalNights: 3, maxDriveHoursPerLeg: 4 });
    const it = await itinerary(tripId, [
      { ...DOVER, nights: 1 },
      { ...HOLYHEAD, nights: 1 },
      { ...DUBLIN, nights: 1 },
    ]);
    const [toDover, toHolyhead, toDublin] = it.summary.legs;
    expect(toDover!.crossings).toEqual([{ kind: "train", name: "Le Shuttle", distanceKm: 58.5, durationMinutes: 35 }]);
    expect(toHolyhead!.crossings).toEqual([]);
    expect(toHolyhead!.drivingMinutes).toBe(toHolyhead!.durationMinutes);
    expect(toDublin!.crossings).toEqual([{ kind: "ferry", name: "Dublin - Holyhead", distanceKm: 109.9, durationMinutes: 195 }]);
    for (const l of it.summary.legs) {
      const crossings = l.crossings ?? [];
      expect(l.drivingMinutes! + crossings.reduce((s, c) => s + c.durationMinutes, 0)).toBe(l.durationMinutes);
      expect(tenthsOf(l.drivingDistanceKm) + crossings.reduce((s, c) => s + tenthsOf(c.distanceKm), 0)).toBe(tenthsOf(l.distanceKm));
    }
    const s = it.summary;
    expect(s.crossingsCount).toBe(2);
    expect(s.totalCrossingMinutes).toBe(35 + 195);
    expect(s.totalCrossingDistanceKm).toBe(168.4);
    expect(s.totalDrivingMinutes! + s.totalCrossingMinutes!).toBe(s.totalDurationMinutes);
    expect(tenthsOf(s.totalDrivingDistanceKm) + tenthsOf(s.totalCrossingDistanceKm)).toBe(tenthsOf(s.totalDistanceKm));
    // The ferry leg is the longest door to door, but not by driving.
    const byDriving = it.summary.legs.reduce((a, b) => (b.drivingMinutes! > a.drivingMinutes! ? b : a));
    expect(s.longestLeg).toEqual({ index: byDriving.index, durationMinutes: byDriving.durationMinutes, drivingMinutes: byDriving.drivingMinutes });
    expect(s.longestLeg!.index).not.toBe(toDublin!.index);
    // Holyhead → Dublin is over 4 h door to door but under it in driving.
    expect(toDublin!.durationMinutes).toBeGreaterThan(240);
    expect(it.violations.filter((v) => v.code === "leg_too_long" && v.legIndex === toDublin!.index)).toEqual([]);
  });

  it("leaves the driving figures null when a leg's crossings are unknown", async () => {
    t.legs.setCrossings(at(DOVER), at(CALAIS), null);
    const tripId = await trip({ origin: CALAIS, totalNights: 1, maxDriveHoursPerLeg: 0.5 });
    const it = await itinerary(tripId, [{ ...DOVER, nights: 1 }]);
    const [out, back] = it.summary.legs;
    expect(back).toMatchObject({ crossings: null, drivingDistanceKm: null, drivingMinutes: null });
    expect(back!.durationMinutes).not.toBeNull();
    expect(it.summary).toMatchObject({
      totalDrivingDistanceKm: null,
      totalDrivingMinutes: null,
      totalCrossingDistanceKm: null,
      totalCrossingMinutes: null,
      crossingsCount: null,
    });
    expect(it.summary.totalDurationMinutes).toBe(out!.durationMinutes! + back!.durationMinutes!);
    // The unknown leg is checked with its whole duration.
    const v = it.violations.find((x) => x.code === "leg_too_long" && x.legIndex === 1)!;
    expect(v.details).toMatchObject({ crossingsKnown: false, actualMinutes: back!.durationMinutes });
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
    expect(tooLong[1]!.message).toMatch(/Bath to York takes \d+ h( \d\d)? of driving, over the 2 h limit/);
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

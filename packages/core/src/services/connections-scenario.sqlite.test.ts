// The owner's "Scotland & the North" trip from start to finish, on the
// recorded routes (decision 58): out on the overnight DFDS ferry IJmuiden –
// Newcastle, home on the overnight P&O ferry Hull – Rotterdam. Without the
// ferries the drive from Antwerp goes through the Channel Tunnel and is far
// over the limit; with them every travel day is under it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FixtureGeocoder, FixtureRouting, loadGeoFixture } from "../geo/fixture.js";
import { InMemoryLegCacheRepository } from "../geo/leg-cache.js";
import { CachedLegService } from "../geo/leg-service.js";
import { createTestServices, type TestServices } from "../testing/index.js";
import { TOOLS } from "../tools/index.js";
import { runTool } from "../tools/types.js";

const fixture = loadGeoFixture();
let t: TestServices;

beforeAll(async () => {
  t = await createTestServices({
    geocoder: new FixtureGeocoder(fixture),
    legs: new CachedLegService(new FixtureRouting(fixture), new InMemoryLegCacheRepository()),
  });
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

// The terminals as the recording script found them (scripts/record-geo-fixtures.ts).
const IJMUIDEN = { placeName: "IJmuiden ferry terminal", lat: 52.4631, lon: 4.58587 };
const NORTH_SHIELDS = { placeName: "North Shields ferry terminal", lat: 54.99227, lon: -1.45347 };
const HULL = { placeName: "Hull ferry terminal", lat: 53.74189, lon: -0.27914 };
const EUROPOORT = { placeName: "Rotterdam Europoort", lat: 51.93287, lon: 4.17365 };

describe("Scotland & the North, by ferry both ways", () => {
  it("has no day over the limit, adds up to the trip's nights, and has its legs in route order", async () => {
    const { trip } = await call("create_trip", {
      title: "Scotland & the North",
      origin: { name: "Antwerp" },
      startDate: "2027-06-26",
      totalNights: 12,
      maxDriveHoursPerLeg: 4,
    });

    // Without the ferries: Antwerp → Newcastle through the Channel Tunnel.
    const stops = [
      { placeName: "Newcastle upon Tyne", nights: 2 },
      { placeName: "Edinburgh", nights: 3 },
      { placeName: "Pitlochry", nights: 2 },
      { placeName: "Alnwick", nights: 1 },
      { placeName: "York", nights: 2 },
    ];
    const plain = (await call("create_itinerary", { tripId: trip.id, name: "By car", theme: "", stops })).itinerary;
    const tunnel = plain.violations.find((v: Json) => v.code === "leg_too_long" && v.legIndex === 0);
    expect(tunnel.details.crossingMinutes).toBeGreaterThan(0);
    expect(tunnel.details.actualMinutes).toBe(528); // the owner's 8 h 48

    // With them: the outward ferry is added with the itinerary, the way home afterwards.
    const created = await call("create_itinerary", {
      tripId: trip.id,
      name: "By ferry",
      theme: "",
      stops,
      connections: [
        {
          from: IJMUIDEN,
          to: NORTH_SHIELDS,
          mode: "ferry",
          name: "DFDS IJmuiden – Newcastle",
          durationMinutes: 975,
          nightsOnBoard: 1,
          link: "https://www.dfds.com/en-gb/ferry-routes/amsterdam-newcastle",
          beforeStopIndex: 0,
        },
      ],
    });
    const home = await call("add_connection", {
      itineraryId: created.itinerary.id,
      from: HULL,
      to: EUROPOORT,
      mode: "ferry",
      name: "P&O Hull – Rotterdam",
      durationMinutes: 720,
      nightsOnBoard: 1,
      link: "https://www.poferries.com/en/hull-rotterdam",
    });
    const it = home.itinerary;

    expect(it.items.map((i: Json) => i.type)).toEqual(["connection", "stop", "stop", "stop", "stop", "stop", "connection"]);
    expect(it.summary.legs.map((l: Json) => `${l.type}: ${l.fromName} → ${l.toName}`)).toEqual([
      "road: Antwerp → IJmuiden ferry terminal",
      "connection: IJmuiden ferry terminal → North Shields ferry terminal",
      "road: North Shields ferry terminal → Newcastle upon Tyne",
      "road: Newcastle upon Tyne → Edinburgh",
      "road: Edinburgh → Pitlochry",
      "road: Pitlochry → Alnwick",
      "road: Alnwick → York",
      "road: York → Hull ferry terminal",
      "connection: Hull ferry terminal → Rotterdam Europoort",
      "road: Rotterdam Europoort → Antwerp",
    ]);
    // Recorded drives, in minutes.
    expect(it.summary.legs.map((l: Json) => l.drivingMinutes)).toEqual([147, 0, 18, 152, 97, 194, 141, 69, 0, 95]);

    // Every travel day under four hours; the nights on board end the days.
    expect(it.violations.filter((v: Json) => v.severity === "error")).toEqual([]);
    expect(it.summary.drivingDays.map((d: Json) => [d.legIndexes, d.drivingMinutes])).toEqual([
      [[0], 147],
      [[2], 18],
      [[3], 152],
      [[4], 97],
      [[5], 194],
      [[6], 141],
      [[7], 69],
      [[9], 95],
    ]);
    expect(it.summary.longestDrive).toMatchObject({ legIndexes: [5], drivingMinutes: 194 });

    // Nights: ten at stops and two on board.
    expect(it.summary).toMatchObject({
      totalNights: 12,
      nightsOnBoard: 2,
      endDate: "2027-07-08",
      connectionsCount: 2,
      totalConnectionMinutes: 975 + 720,
      crossingsCount: 0,
      totalDrivingMinutes: 147 + 18 + 152 + 97 + 194 + 141 + 69 + 95,
    });
    expect(it.connections.map((c: Json) => [c.name, c.departureDate, c.arrivalDate])).toEqual([
      ["DFDS IJmuiden – Newcastle", "2027-06-26", "2027-06-27"],
      ["P&O Hull – Rotterdam", "2027-07-07", "2027-07-08"],
    ]);
    expect(it.stops.map((s: Json) => [s.placeName, s.arrivalDate, s.departureDate])).toEqual([
      ["Newcastle upon Tyne", "2027-06-27", "2027-06-29"],
      ["Edinburgh", "2027-06-29", "2027-07-02"],
      ["Pitlochry", "2027-07-02", "2027-07-04"],
      ["Alnwick", "2027-07-04", "2027-07-05"],
      ["York", "2027-07-05", "2027-07-07"],
    ]);
    expect(it.summary.bookAhead.map((b: Json) => [b.type, b.title])).toEqual([
      ["connection", "DFDS IJmuiden – Newcastle"],
      ["connection", "P&O Hull – Rotterdam"],
    ]);
    expect(it.violations).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { OsrmRouting, parseOsrmRoute } from "./osrm.js";
import { decodePolyline } from "./polyline.js";
import { fakeClock, fakeFetch, readSample } from "./test-helpers.js";
import { GeoUnavailableError } from "./types.js";

// Inputs are real answers from router.project-osrm.org, recorded by
// scripts/record-geo-fixtures.ts (waypoint hints trimmed).
const yorkEdinburgh = JSON.parse(readSample("osrm-route-york-edinburgh.json")) as {
  routes: Array<{ distance: number; duration: number; geometry: string }>;
};
const noRoute = JSON.parse(readSample("osrm-no-route.json")) as { status: number; body: unknown };

const YORK = { lat: 53.95997, lon: -1.08137 };
const EDINBURGH = { lat: 55.95335, lon: -3.18837 };

function osrm(answers: Parameters<typeof fakeFetch>[0], extra: Partial<ConstructorParameters<typeof OsrmRouting>[0]> = {}) {
  const fetch = fakeFetch(answers);
  const clock = fakeClock();
  const provider = new OsrmRouting({ baseUrl: "https://osrm.example.test/", fetch, ...clock, ...extra });
  return { provider, fetch, clock };
}

describe("OsrmRouting", () => {
  it("parses a real route: distance, duration and the polyline", async () => {
    const { provider, fetch } = osrm([{ status: 200, body: yorkEdinburgh }]);
    const result = await provider.route(YORK, EDINBURGH, "driving");
    const recorded = yorkEdinburgh.routes[0]!;
    expect(result).toEqual({
      distanceMeters: recorded.distance,
      durationSeconds: recorded.duration,
      geometry: recorded.geometry,
      // All driving: the steps show no ferry or train.
      crossings: [],
    });
    // Sanity on the recording itself: York to Edinburgh is ~330 km, ~4 h.
    expect(result!.distanceMeters / 1000).toBeGreaterThan(280);
    expect(result!.distanceMeters / 1000).toBeLessThan(380);
    const line = decodePolyline(result!.geometry!);
    expect(line[0]!.lat).toBeCloseTo(YORK.lat, 1);
    expect(line.at(-1)!.lat).toBeCloseTo(EDINBURGH.lat, 1);
    expect(fetch.calls[0]!.url).toBe(
      "https://osrm.example.test/route/v1/driving/-1.08137,53.95997;-3.18837,55.95335?overview=simplified&geometries=polyline&steps=true",
    );
  });

  it("answers null for a real NoRoute answer", async () => {
    expect(noRoute.status).toBe(400);
    const { provider } = osrm([{ status: noRoute.status, body: noRoute.body }]);
    expect(await provider.route({ lat: 19.6, lon: -155.5 }, { lat: 34, lon: -118.2 }, "driving")).toBeNull();
  });

  it("answers null for NoSegment and for an Ok answer without routes", () => {
    expect(parseOsrmRoute(400, JSON.stringify({ code: "NoSegment", message: "Could not find a matching segment" }))).toBeNull();
    expect(parseOsrmRoute(200, JSON.stringify({ code: "Ok", routes: [] }))).toBeNull();
  });

  it("throws on other error codes", () => {
    expect(() => parseOsrmRoute(400, JSON.stringify({ code: "InvalidQuery", message: "Query string malformed" }))).toThrow(
      /InvalidQuery \(Query string malformed\)/,
    );
    expect(() => parseOsrmRoute(200, "<html>")).toThrow(GeoUnavailableError);
  });

  it("uses the cycling profile path on a self-hosted server", async () => {
    const { provider, fetch } = osrm([{ status: 200, body: yorkEdinburgh }]);
    await provider.route(YORK, EDINBURGH, "cycling");
    expect(fetch.calls[0]!.url).toContain("/route/v1/cycling/");
  });

  it("refuses cycling on the demo server instead of returning car routes", async () => {
    const fetch = fakeFetch([{ status: 200, body: yorkEdinburgh }]);
    const provider = new OsrmRouting({ baseUrl: "https://router.project-osrm.org", fetch });
    await expect(provider.route(YORK, EDINBURGH, "cycling")).rejects.toThrow(/has no cycling profile/);
    expect(fetch.calls).toHaveLength(0);
    await expect(provider.route(YORK, EDINBURGH, "driving")).resolves.not.toBeNull();
  });

  it("honours an explicit profile list", async () => {
    const { provider } = osrm([{ status: 200, body: yorkEdinburgh }], { profiles: ["cycling"] });
    await expect(provider.route(YORK, EDINBURGH, "driving")).rejects.toThrow(/has no driving profile/);
  });

  it("retries after a 429 and then succeeds", async () => {
    const { provider, clock } = osrm([
      { status: 429, headers: { "Retry-After": "2" } },
      { status: 200, body: yorkEdinburgh },
    ]);
    expect(await provider.route(YORK, EDINBURGH, "driving")).not.toBeNull();
    expect(clock.sleeps).toEqual([2000]);
  });

  it("throws GeoUnavailableError on 403, 5xx and timeouts", async () => {
    await expect(osrm([{ status: 403, text: "Forbidden" }]).provider.route(YORK, EDINBURGH, "driving")).rejects.toThrow(
      /HTTP 403/,
    );
    await expect(osrm([{ status: 502, text: "Bad Gateway" }]).provider.route(YORK, EDINBURGH, "driving")).rejects.toThrow(
      GeoUnavailableError,
    );
    await expect(
      osrm([{ hang: true }], { timeoutMs: 20 }).provider.route(YORK, EDINBURGH, "driving"),
    ).rejects.toThrow(/did not answer within/);
  });
});

// Real answers from router.project-osrm.org with steps (recorded by
// scripts/record-geo-fixtures.ts, per-step geometry and intersections
// trimmed). What the public server says: the Channel Tunnel is a step with
// mode "ferry" named "Le Shuttle"; a car ferry is mode "ferry" with the
// route's name; everything else is "driving".
describe("OSRM crossings", () => {
  const parse = (file: string) => parseOsrmRoute(200, readSample(file))!;
  const raw = (file: string) =>
    JSON.parse(readSample(file)) as { routes: Array<{ distance: number; duration: number; legs: Array<{ steps: Array<{ mode: string }> }> }> };

  it("reports the Channel Tunnel as a shuttle train, with the rest driving", () => {
    const leg = parse("osrm-route-antwerp-canterbury.json");
    expect(leg.crossings).toEqual([{ kind: "train", name: "Le Shuttle", distanceMeters: 58_480.5, durationSeconds: 2114.8 }]);
    const route = raw("osrm-route-antwerp-canterbury.json").routes[0]!;
    expect(new Set(route.legs[0]!.steps.map((s) => s.mode))).toEqual(new Set(["driving", "ferry"]));
    // About 296 km and 3 h 33 door to door, of which 35 min on the shuttle.
    expect(leg.distanceMeters / 1000).toBeCloseTo(295.8, 0);
    expect(leg.durationSeconds - leg.crossings![0]!.durationSeconds).toBeGreaterThan(2.5 * 3600);
  });

  it("reports a car ferry by its name", () => {
    expect(parse("osrm-route-portsmouth-ryde.json").crossings).toEqual([
      { kind: "ferry", name: "Wightlink: Fishbourne - Portsmouth", distanceMeters: 10_969.8, durationSeconds: 2399.4 },
    ]);
  });

  it("keeps two ferries in one leg apart, in route order", () => {
    // The demo server takes Oban to Craignure (Mull) over Corran and
    // Lochaline–Fishnish, not the direct Oban–Craignure ferry.
    const crossings = parse("osrm-route-oban-craignure.json").crossings!;
    expect(crossings.map((c) => [c.kind, c.name])).toEqual([
      ["ferry", "Corran Ferry"],
      ["ferry", "Lochaline - Fishnish"],
    ]);
    expect(crossings.map((c) => Math.round(c.durationSeconds / 60))).toEqual([5, 20]);
  });

  it("merges consecutive steps of one crossing, and takes a train mode at its word", () => {
    const step = (mode: string, distance: number, duration: number, name = "") => ({ mode, name, distance, duration });
    const body = {
      code: "Ok",
      routes: [
        {
          distance: 100,
          duration: 100,
          legs: [
            {
              steps: [
                step("driving", 10, 10, "A2"),
                step("ferry", 20, 20, "Calais - Dover"),
                step("ferry", 30, 30),
                step("driving", 0, 0),
                step("ferry", 5, 5, "Calais - Dover"),
                step("driving", 10, 10, "A20"),
                step("train", 25, 25, "Autozug"),
                step("driving", 0, 0, "arrive"),
              ],
            },
          ],
        },
      ],
    };
    expect(parseOsrmRoute(200, JSON.stringify(body))!.crossings).toEqual([
      { kind: "ferry", name: "Calais - Dover", distanceMeters: 55, durationSeconds: 55 },
      { kind: "train", name: "Autozug", distanceMeters: 25, durationSeconds: 25 },
    ]);
  });

  it("answers crossings unknown (null) when a server sends no steps", () => {
    const noSteps = { code: "Ok", routes: [{ distance: 5, duration: 5, geometry: "abc" }] };
    expect(parseOsrmRoute(200, JSON.stringify(noSteps))!.crossings).toBeNull();
  });
});

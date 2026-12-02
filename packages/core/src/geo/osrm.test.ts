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
    });
    // Sanity on the recording itself: York to Edinburgh is ~330 km, ~4 h.
    expect(result!.distanceMeters / 1000).toBeGreaterThan(280);
    expect(result!.distanceMeters / 1000).toBeLessThan(380);
    const line = decodePolyline(result!.geometry!);
    expect(line[0]!.lat).toBeCloseTo(YORK.lat, 1);
    expect(line.at(-1)!.lat).toBeCloseTo(EDINBURGH.lat, 1);
    expect(fetch.calls[0]!.url).toBe(
      "https://osrm.example.test/route/v1/driving/-1.08137,53.95997;-3.18837,55.95335?overview=simplified&geometries=polyline",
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

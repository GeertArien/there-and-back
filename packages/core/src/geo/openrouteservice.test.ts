import { describe, expect, it } from "vitest";
import {
  OpenRouteServiceGeocoder,
  OpenRouteServiceRouting,
  parseOrsDirections,
  parseOrsGeocode,
} from "./openrouteservice.js";
import { fakeClock, fakeFetch } from "./test-helpers.js";
import { GeoUnavailableError } from "./types.js";

// These answers follow the documented openrouteservice formats
// (POST /v2/directions/{profile} JSON, Pelias /geocode/search GeoJSON). They
// are NOT recorded from the live service: we have no key yet. The opt-in
// openrouteservice.live.test.ts checks the real thing.
const KEY = "test-key-5b3ce3597851110001cf6248";

const directionsOk = {
  bbox: [-3.19, 53.96, -1.08, 55.95],
  routes: [
    {
      summary: { distance: 330123.4, duration: 14123.5 },
      bbox: [-3.19, 53.96, -1.08, 55.95],
      geometry: "u{~vHfpyE_ulLnnqC",
      way_points: [0, 1],
    },
  ],
  metadata: { attribution: "openrouteservice.org | OpenStreetMap contributors", service: "routing" },
};
const routeNotFound = {
  error: { code: 2009, message: "Route could not be found - Unable to find a route between points 0 and 1." },
  info: { engine: { version: "8.0.0" }, timestamp: 1733150000000 },
};
const pointNotFound = {
  error: { code: 2010, message: "Could not find routable point within a radius of 350.0 meters of specified coordinate 0." },
  info: { timestamp: 1733150000000 },
};
const geocodeOk = {
  geocoding: { version: "0.2", query: { text: "Canterbury" } },
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [1.080253, 51.280028] },
      properties: {
        id: "101750367",
        layer: "locality",
        name: "Canterbury",
        country: "United Kingdom",
        country_a: "GBR",
        country_code: "GB",
        region: "Kent",
        label: "Canterbury, England, United Kingdom",
      },
    },
    { type: "Feature", geometry: { type: "Point" }, properties: { name: "broken" } },
  ],
};

const A = { lat: 53.95997, lon: -1.08137 };
const B = { lat: 55.95335, lon: -3.18837 };

function routing(answers: Parameters<typeof fakeFetch>[0], extra: { timeoutMs?: number } = {}) {
  const fetch = fakeFetch(answers);
  const clock = fakeClock();
  return { provider: new OpenRouteServiceRouting({ apiKey: KEY, fetch, ...clock, ...extra }), fetch, clock };
}
function geocoding(answers: Parameters<typeof fakeFetch>[0]) {
  const fetch = fakeFetch(answers);
  const clock = fakeClock();
  return { geocoder: new OpenRouteServiceGeocoder({ apiKey: KEY, fetch, ...clock }), fetch, clock };
}

describe("OpenRouteServiceRouting", () => {
  it("posts the coordinates with the key in the header and parses the summary", async () => {
    const { provider, fetch } = routing([{ status: 200, body: directionsOk }]);
    const result = await provider.route(A, B, "driving");
    expect(result).toEqual({ distanceMeters: 330123.4, durationSeconds: 14123.5, geometry: "u{~vHfpyE_ulLnnqC" });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://api.openrouteservice.org/v2/directions/driving-car");
    expect(call.url).not.toContain(KEY);
    expect(call.init?.method).toBe("POST");
    expect(new Headers(call.init?.headers).get("authorization")).toBe(KEY);
    expect(JSON.parse(String(call.init?.body))).toMatchObject({
      coordinates: [
        [A.lon, A.lat],
        [B.lon, B.lat],
      ],
    });
  });

  it("uses cycling-regular for cycling", async () => {
    const { provider, fetch } = routing([{ status: 200, body: directionsOk }]);
    await provider.route(A, B, "cycling");
    expect(fetch.calls[0]!.url).toMatch(/\/v2\/directions\/cycling-regular$/);
  });

  it("answers null for 'route not found' (2009) and 'no routable point' (2010)", async () => {
    expect(await routing([{ status: 404, body: routeNotFound }]).provider.route(A, B, "driving")).toBeNull();
    expect(await routing([{ status: 404, body: pointNotFound }]).provider.route(A, B, "driving")).toBeNull();
  });

  it("treats a zero-length route (summary without figures) as 0", () => {
    const zero = { routes: [{ summary: {}, geometry: "" }] };
    expect(parseOrsDirections(200, JSON.stringify(zero))).toEqual({ distanceMeters: 0, durationSeconds: 0, geometry: "" });
  });

  it("throws on other ORS errors, naming the code", () => {
    const tooFar = { error: { code: 2004, message: "Request parameters exceed the server configuration limits." } };
    expect(() => parseOrsDirections(400, JSON.stringify(tooFar))).toThrow(/error 2004/);
  });

  it("throws GeoUnavailableError on 401/403 without leaking the key", async () => {
    for (const status of [401, 403]) {
      const err = (await routing([{ status, body: { error: "Access to this API has been disallowed" } }])
        .provider.route(A, B, "driving")
        .catch((e: unknown) => e)) as Error;
      expect(err).toBeInstanceOf(GeoUnavailableError);
      expect(err.message).toContain(`HTTP ${status}`);
      expect(err.message).toContain("ORS_API_KEY");
      expect(err.message).not.toContain(KEY);
    }
  });

  it("waits on 429 and then succeeds", async () => {
    const { provider, clock } = routing([
      { status: 429, headers: { "Retry-After": "20" }, body: { error: "Rate limit exceeded" } },
      { status: 200, body: directionsOk },
    ]);
    expect(await provider.route(A, B, "driving")).not.toBeNull();
    expect(clock.sleeps).toContain(20_000);
  });

  it("spaces requests to the free plan's 40 a minute", async () => {
    const { provider, clock } = routing([{ status: 200, body: directionsOk }]);
    await Promise.all([provider.route(A, B, "driving"), provider.route(B, A, "driving")]);
    expect(clock.sleeps).toEqual([1500]);
  });

  it("throws GeoUnavailableError on 5xx and timeouts", async () => {
    await expect(routing([{ status: 502, text: "Bad gateway" }]).provider.route(A, B, "driving")).rejects.toThrow(
      /HTTP 502/,
    );
    await expect(routing([{ hang: true }], { timeoutMs: 20 }).provider.route(A, B, "driving")).rejects.toThrow(
      /did not answer within/,
    );
  });
});

describe("OpenRouteServiceGeocoder", () => {
  it("sends the text, size and country boundary with the key in the header", async () => {
    const { geocoder, fetch } = geocoding([{ status: 200, body: geocodeOk }]);
    const places = await geocoder.search("Canterbury", { country: "gb", limit: 3 });
    expect(places).toEqual([
      { name: "Canterbury", label: "Canterbury, England, United Kingdom", lat: 51.28003, lon: 1.08025, country: "GB" },
    ]);
    const url = new URL(fetch.calls[0]!.url);
    expect(url.pathname).toBe("/geocode/search");
    expect(url.searchParams.get("text")).toBe("Canterbury");
    expect(url.searchParams.get("size")).toBe("3");
    expect(url.searchParams.get("boundary.country")).toBe("GB");
    expect(fetch.calls[0]!.url).not.toContain(KEY);
    expect(new Headers(fetch.calls[0]!.init?.headers).get("authorization")).toBe(KEY);
  });

  it("returns an empty list for an empty FeatureCollection", () => {
    expect(parseOrsGeocode(JSON.stringify({ type: "FeatureCollection", features: [] }))).toEqual([]);
  });

  it("throws GeoUnavailableError on 403 and on odd answers", async () => {
    await expect(geocoding([{ status: 403, body: { error: "Quota exceeded" } }]).geocoder.search("x")).rejects.toThrow(
      /ORS_API_KEY/,
    );
    expect(() => parseOrsGeocode(JSON.stringify({ nope: true }))).toThrow(GeoUnavailableError);
  });
});

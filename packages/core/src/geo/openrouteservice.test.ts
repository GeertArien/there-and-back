import { describe, expect, it } from "vitest";
import {
  OpenRouteServiceGeocoder,
  OpenRouteServiceRouting,
  parseOrsDirections,
  parseOrsGeocode,
} from "./openrouteservice.js";
import { greatCircleMeters } from "./math.js";
import { encodePolyline } from "./polyline.js";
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
        macroregion: "England",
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
    // Without the waytype extra in the answer, crossings are unknown.
    expect(result).toEqual({ distanceMeters: 330123.4, durationSeconds: 14123.5, geometry: "u{~vHfpyE_ulLnnqC", crossings: null });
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
      instructions: true,
      extra_info: ["waytype"],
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
    expect(parseOrsDirections(200, JSON.stringify(zero))).toEqual({ distanceMeters: 0, durationSeconds: 0, geometry: "", crossings: null });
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
      {
        name: "Canterbury",
        label: "Canterbury, England, United Kingdom",
        lat: 51.28003,
        lon: 1.08025,
        country: "GB",
        // The macroregion (England), not the region (a county): decision 56.
        region: "England",
        countryName: "United Kingdom",
      },
    ]);
    const url = new URL(fetch.calls[0]!.url);
    expect(url.pathname).toBe("/geocode/search");
    expect(url.searchParams.get("text")).toBe("Canterbury");
    expect(url.searchParams.get("size")).toBe("3");
    expect(url.searchParams.get("boundary.country")).toBe("GB");
    expect(fetch.calls[0]!.url).not.toContain(KEY);
    expect(new Headers(fetch.calls[0]!.init?.headers).get("authorization")).toBe(KEY);
  });

  it("reverse: asks /geocode/reverse at town level and answers the first feature, or null", async () => {
    const { geocoder, fetch } = geocoding([
      { status: 200, body: geocodeOk },
      { status: 200, body: { type: "FeatureCollection", features: [] } },
    ]);
    expect(await geocoder.reverse(51.28, 1.08)).toMatchObject({ name: "Canterbury", region: "England", countryName: "United Kingdom" });
    const url = new URL(fetch.calls[0]!.url);
    expect(url.pathname).toBe("/geocode/reverse");
    expect(url.searchParams.get("point.lat")).toBe("51.28");
    expect(url.searchParams.get("point.lon")).toBe("1.08");
    expect(url.searchParams.get("layers")).toContain("locality");
    expect(await geocoder.reverse(0, -30)).toBeNull();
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

// Crossings, from answers shaped as the documentation describes them (the
// `waytype` extra: [from, to, value] ranges over the geometry's points, with
// way type 9 = ferry, and a per-value summary; steps with way_points). Not
// recorded from the live service.
describe("openrouteservice crossings", () => {
  // Portsmouth → Gunwharf terminal → mid-Solent → Fishbourne → Ryde.
  const line = [
    { lat: 50.7989, lon: -1.0912 },
    { lat: 50.7953, lon: -1.1076 },
    { lat: 50.766, lon: -1.155 },
    { lat: 50.7333, lon: -1.205 },
    { lat: 50.7299, lon: -1.1614 },
  ];
  const length = (from: number, to: number) => {
    let m = 0;
    for (let i = from; i < to; i++) m += greatCircleMeters(line[i]!, line[i + 1]!);
    return m;
  };
  const step = (from: number, to: number, duration: number, name: string) => ({
    distance: Math.round(length(from, to)),
    duration,
    type: 6,
    instruction: `Continue onto ${name}`,
    name,
    way_points: [from, to],
  });
  function answer(options: {
    values: Array<[number, number, number]>;
    ferryMeters?: number;
    steps: ReturnType<typeof step>[];
    key?: "waytypes" | "waytype";
    geometry?: string | null;
  }) {
    const summaryByValue = new Map<number, number>();
    for (const [a, b, v] of options.values) summaryByValue.set(v, (summaryByValue.get(v) ?? 0) + length(a, b));
    if (options.ferryMeters !== undefined) summaryByValue.set(9, options.ferryMeters);
    const extra = {
      values: options.values,
      summary: [...summaryByValue].map(([value, distance]) => ({ value, distance, amount: 0 })),
    };
    return JSON.stringify({
      routes: [
        {
          summary: { distance: 18_720.2, duration: 3291 },
          segments: [{ distance: 18_720.2, duration: 3291, steps: [...options.steps, { ...step(4, 4, 0, "-"), type: 10 }] }],
          ...(options.geometry === null ? {} : { geometry: options.geometry ?? encodePolyline(line) }),
          way_points: [0, 4],
          extras: { [options.key ?? "waytypes"]: extra },
        },
      ],
    });
  }

  it("reports a ferry: distance from the extra's summary, duration and name from its step", () => {
    const text = answer({
      values: [
        [0, 1, 3],
        [1, 3, 9],
        [3, 4, 2],
      ],
      ferryMeters: 10_969.8,
      steps: [step(0, 1, 120, "Gunwharf Road"), step(1, 3, 2399.4, "Wightlink: Fishbourne - Portsmouth"), step(3, 4, 300, "A3054")],
    });
    expect(parseOrsDirections(200, text)!.crossings).toEqual([
      { kind: "ferry", distanceMeters: 10_969.8, durationSeconds: 2399.4, name: "Wightlink: Fishbourne - Portsmouth" },
    ]);
  });

  it("estimates the duration in proportion when a step runs on past the ferry", () => {
    const text = answer({
      values: [
        [0, 1, 3],
        [1, 3, 9],
        [3, 4, 2],
      ],
      steps: [step(0, 1, 120, "Gunwharf Road"), step(1, 4, 3000, "Wightlink")],
    });
    const [ferry] = parseOrsDirections(200, text)!.crossings!;
    expect(ferry!.durationSeconds).toBeCloseTo((3000 * length(1, 3)) / length(1, 4), 0);
    expect(ferry!.distanceMeters).toBeCloseTo(length(1, 3), 0);
    expect(ferry!.name).toBe("Wightlink");
  });

  it("merges touching ferry ranges and keeps separate ones apart, sharing out the stated distance", () => {
    const text = answer({
      values: [
        [0, 1, 9],
        [1, 2, 9],
        [2, 3, 3],
        [3, 4, 9],
      ],
      ferryMeters: 20_000,
      steps: [step(0, 2, 600, "Corran Ferry"), step(2, 3, 900, "A861"), step(3, 4, 1200, "Lochaline - Fishnish")],
    });
    const crossings = parseOrsDirections(200, text)!.crossings!;
    expect(crossings.map((c) => [c.name, c.durationSeconds])).toEqual([
      ["Corran Ferry", 600],
      ["Lochaline - Fishnish", 1200],
    ]);
    expect(crossings[0]!.distanceMeters + crossings[1]!.distanceMeters).toBeCloseTo(20_000, 0);
    expect(crossings[0]!.distanceMeters / crossings[1]!.distanceMeters).toBeCloseTo(length(0, 2) / length(3, 4), 2);
  });

  it("calls a ferry way named as a shuttle train a train", () => {
    const text = answer({ values: [[0, 4, 9]], steps: [step(0, 4, 2114.8, "Le Shuttle")], key: "waytype" });
    expect(parseOrsDirections(200, text)!.crossings).toMatchObject([{ kind: "train", name: "Le Shuttle", durationSeconds: 2114.8 }]);
  });

  it("answers [] without ferry ranges, and null when it cannot tell", () => {
    const steps = [step(0, 4, 1000, "A3")];
    expect(parseOrsDirections(200, answer({ values: [[0, 4, 3]], steps }))!.crossings).toEqual([]);
    // A ferry range but no geometry to place it on.
    expect(parseOrsDirections(200, answer({ values: [[0, 4, 9]], steps, geometry: null }))!.crossings).toBeNull();
    // An unnamed ferry ("-") has no name.
    expect(parseOrsDirections(200, answer({ values: [[0, 4, 9]], steps: [step(0, 4, 50, "-")] }))!.crossings).toEqual([
      { kind: "ferry", distanceMeters: Math.round(length(0, 4) * 10) / 10, durationSeconds: 50 },
    ]);
  });
});

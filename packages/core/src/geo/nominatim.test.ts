import { describe, expect, it } from "vitest";
import { NominatimGeocoder, parseNominatimReverse, parseNominatimSearch } from "./nominatim.js";
import { fakeClock, fakeFetch, readSample } from "./test-helpers.js";
import { GeoUnavailableError } from "./types.js";

// Inputs are real answers from nominatim.openstreetmap.org, recorded by
// scripts/record-geo-fixtures.ts.
const canterbury = readSample("nominatim-search-canterbury.json");
const empty = readSample("nominatim-search-empty.json");

function nominatim(answers: Parameters<typeof fakeFetch>[0], extra: { timeoutMs?: number } = {}) {
  const fetch = fakeFetch(answers);
  const clock = fakeClock();
  const geocoder = new NominatimGeocoder({
    baseUrl: "https://nominatim.example.test/",
    userAgent: "there-and-back-test",
    fetch,
    ...clock,
    ...extra,
  });
  return { geocoder, fetch, clock };
}

describe("NominatimGeocoder", () => {
  it("parses a real answer into places, best first", async () => {
    const { geocoder } = nominatim([{ status: 200, text: canterbury }]);
    const places = await geocoder.search("Canterbury", { country: "GB" });
    expect(places).toHaveLength(2);
    expect(places[0]).toEqual({
      name: "Canterbury",
      label: "Canterbury, Kent, England, CT1 2JA, United Kingdom",
      lat: 51.28003,
      lon: 1.08025,
      country: "GB",
      region: "England",
      countryName: "United Kingdom",
    });
  });

  it("reverse: town level, in English; the region is the state (England, Auvergne-Rhône-Alpes)", async () => {
    const { geocoder, fetch } = nominatim([
      { status: 200, text: readSample("nominatim-reverse-bath.json") },
      { status: 200, text: readSample("nominatim-reverse-annecy.json") },
    ]);
    expect(await geocoder.reverse(51.38106, -2.35901)).toEqual({
      name: "Bath",
      label: "Bath, Bath and North East Somerset, West of England, England, United Kingdom",
      lat: 51.38139,
      lon: -2.3597,
      country: "GB",
      region: "England",
      countryName: "United Kingdom",
    });
    const url = new URL(fetch.calls[0]!.url);
    expect(url.pathname).toBe("/reverse");
    expect(url.searchParams.get("zoom")).toBe("10");
    expect(url.searchParams.get("addressdetails")).toBe("1");
    expect(url.searchParams.get("accept-language")).toBe("en");
    // France also has region "Metropolitan France", which is not what people travel by.
    expect(await geocoder.reverse(45.8992, 6.1294)).toMatchObject({ name: "Annecy", region: "Auvergne-Rhône-Alpes", countryName: "France", country: "FR" });
  });

  it("reverse: nothing there (the open sea) is null, not an error", async () => {
    expect(parseNominatimReverse(readSample("nominatim-reverse-sea.json"))).toBeNull();
    expect(() => parseNominatimReverse("[1, 2]")).toThrow(GeoUnavailableError);
  });

  it("returns an empty list when nothing matches (real empty answer)", async () => {
    const { geocoder } = nominatim([{ status: 200, text: empty }]);
    expect(await geocoder.search("Zzyzx Nowhere")).toEqual([]);
  });

  it("does not call the server for an empty query", async () => {
    const { geocoder, fetch } = nominatim([{ status: 200, text: empty }]);
    expect(await geocoder.search("   ")).toEqual([]);
    expect(fetch.calls).toHaveLength(0);
  });

  it("sends the User-Agent, the country hint and the limit", async () => {
    const { geocoder, fetch } = nominatim([{ status: 200, text: canterbury }]);
    await geocoder.search(" Canterbury ", { country: "GB", limit: 2 });
    const call = fetch.calls[0]!;
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe("https://nominatim.example.test/search");
    expect(url.searchParams.get("q")).toBe("Canterbury");
    expect(url.searchParams.get("countrycodes")).toBe("gb");
    expect(url.searchParams.get("limit")).toBe("2");
    expect(url.searchParams.get("format")).toBe("jsonv2");
    expect(new Headers(call.init?.headers).get("user-agent")).toBe("there-and-back-test");
  });

  it("sends at most one request per second", async () => {
    const { geocoder, fetch, clock } = nominatim([{ status: 200, text: empty }]);
    const start = clock.now();
    await Promise.all([geocoder.search("a"), geocoder.search("b"), geocoder.search("c")]);
    expect(fetch.calls).toHaveLength(3);
    // The fake clock jumps forward on every sleep: three requests, two gaps.
    expect(clock.now() - start).toBe(2000);
  });

  it("skips malformed items instead of failing the whole answer", () => {
    const places = parseNominatimSearch(
      JSON.stringify([{ lat: "x", lon: "1", display_name: "Broken" }, { lat: "51", lon: "1", display_name: "Somewhere, Kent" }]),
    );
    expect(places).toEqual([{ name: "Somewhere", label: "Somewhere, Kent", lat: 51, lon: 1 }]);
  });

  it("retries after a 429 and then succeeds", async () => {
    const { geocoder, clock } = nominatim([{ status: 429, headers: { "Retry-After": "5" } }, { status: 200, text: canterbury }]);
    expect(await geocoder.search("Canterbury")).toHaveLength(2);
    expect(clock.sleeps).toContain(5000);
  });

  it("throws GeoUnavailableError on 403 (blocked), 5xx, odd answers and timeouts", async () => {
    await expect(nominatim([{ status: 403, text: "Access blocked" }]).geocoder.search("x")).rejects.toThrow(
      /NOMINATIM_USER_AGENT/,
    );
    await expect(nominatim([{ status: 500, text: "oops" }]).geocoder.search("x")).rejects.toThrow(GeoUnavailableError);
    await expect(nominatim([{ status: 200, body: { error: "?" } }]).geocoder.search("x")).rejects.toThrow(
      /unexpected answer/,
    );
    await expect(nominatim([{ hang: true }], { timeoutMs: 20 }).geocoder.search("x")).rejects.toThrow(
      /did not answer within/,
    );
  });
});

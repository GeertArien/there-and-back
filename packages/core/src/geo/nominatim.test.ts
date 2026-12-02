import { describe, expect, it } from "vitest";
import { NominatimGeocoder, parseNominatimSearch } from "./nominatim.js";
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
    });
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

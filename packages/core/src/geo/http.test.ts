import { describe, expect, it } from "vitest";
import { geoRequest, parseRetryAfter, RateLimiter } from "./http.js";
import { fakeClock, fakeFetch } from "./test-helpers.js";
import { GeoUnavailableError } from "./types.js";

const req = { url: "https://example.test/route?secret=abc", service: "Example" };

describe("parseRetryAfter", () => {
  it("reads seconds and HTTP dates", () => {
    expect(parseRetryAfter("3", 0)).toBe(3000);
    expect(parseRetryAfter("1.5", 0)).toBe(1500);
    const now = Date.parse("2026-12-02T10:00:00Z");
    expect(parseRetryAfter("Wed, 02 Dec 2026 10:00:20 GMT", now)).toBe(20_000);
    expect(parseRetryAfter(null, 0)).toBeNull();
    expect(parseRetryAfter("soon", 0)).toBeNull();
  });
});

describe("RateLimiter", () => {
  it("spaces starts by the minimum interval, in call order", async () => {
    // A clock that stands still: each caller's wait is measured from the same moment.
    const sleeps: number[] = [];
    const limiter = new RateLimiter(1000, { now: () => 0, sleep: async (ms) => void sleeps.push(ms) });
    await Promise.all([limiter.acquire(), limiter.acquire(), limiter.acquire()]);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it("does not wait when the interval has already passed", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(1000, clock);
    await limiter.acquire();
    clock.advance(5000);
    await limiter.acquire();
    expect(clock.sleeps).toEqual([]);
  });
});

describe("geoRequest", () => {
  it("returns the answer for ordinary statuses, including 4xx the provider interprets", async () => {
    const fetch = fakeFetch([{ status: 400, body: { code: "NoRoute" } }]);
    const res = await geoRequest(req, { fetch });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.text)).toEqual({ code: "NoRoute" });
  });

  it("waits as Retry-After asks on 429, then succeeds", async () => {
    const clock = fakeClock();
    const fetch = fakeFetch([
      { status: 429, headers: { "Retry-After": "7" } },
      { status: 200, body: { ok: true } },
    ]);
    const res = await geoRequest(req, { fetch, ...clock });
    expect(res.status).toBe(200);
    expect(clock.sleeps).toEqual([7000]);
    expect(fetch.calls).toHaveLength(2);
  });

  it("backs off exponentially on 429 without Retry-After, and gives up after maxRetries", async () => {
    const clock = fakeClock();
    const fetch = fakeFetch([{ status: 429 }]);
    await expect(geoRequest(req, { fetch, ...clock, maxRetries: 3 })).rejects.toThrow(/rate limiting/);
    expect(clock.sleeps).toEqual([2000, 4000, 8000]);
    expect(fetch.calls).toHaveLength(4);
  });

  it("fails at once when the 429 asks for a longer wait than allowed", async () => {
    const clock = fakeClock();
    const fetch = fakeFetch([{ status: 429, headers: { "Retry-After": "3600" } }]);
    const err = await geoRequest(req, { fetch, ...clock }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GeoUnavailableError);
    expect((err as Error).message).toMatch(/retry after 3600 s/);
    expect(clock.sleeps).toEqual([]);
  });

  it("turns 401/403 into GeoUnavailableError with the hint, without the URL's query", async () => {
    const fetch = fakeFetch([{ status: 401, body: { error: "bad key" } }]);
    const err = (await geoRequest({ ...req, authHint: "Check EXAMPLE_KEY." }, { fetch }).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GeoUnavailableError);
    expect(err.message).toContain("HTTP 401 from example.test");
    expect(err.message).toContain("Check EXAMPLE_KEY.");
    expect(err.message).not.toContain("secret");
  });

  it("turns 5xx into GeoUnavailableError", async () => {
    const fetch = fakeFetch([{ status: 503, text: "<html>down</html>" }]);
    await expect(geoRequest(req, { fetch })).rejects.toThrow(/not working right now \(HTTP 503/);
  });

  it("times out a request that never answers", async () => {
    const fetch = fakeFetch([{ hang: true }]);
    await expect(geoRequest(req, { fetch, timeoutMs: 20 })).rejects.toThrow(/did not answer within/);
  });

  it("reports a network failure with its cause", async () => {
    const fetch = fakeFetch([{ throws: new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") }) }]);
    await expect(geoRequest(req, { fetch })).rejects.toThrow(/could not be reached at example.test: ECONNREFUSED/);
  });

  it("goes through the limiter for every attempt", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(500, clock);
    const fetch = fakeFetch([{ status: 429, headers: { "Retry-After": "0" } }, { status: 200, body: {} }]);
    await geoRequest({ ...req, limiter }, { fetch, ...clock });
    // Retry-After 0 means no extra wait, but the limiter still spaces the retry.
    expect(clock.sleeps).toEqual([0, 500]);
  });
});

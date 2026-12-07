import { describe, expect, it } from "vitest";
import { InMemoryLegCacheRepository, LEG_DETAIL, type LegCacheRepository } from "./leg-cache.js";
import { CachedLegService, UnconfiguredLegService } from "./leg-service.js";
import {
  GeoUnavailableError,
  type LatLon,
  type RouteProfile,
  type RouteResult,
  type RoutingProvider,
} from "./types.js";

const ANTWERP = { lat: 51.22111, lon: 4.39971 };
const CANTERBURY = { lat: 51.28003, lon: 1.08025 };
const RYE = { lat: 50.95, lon: 0.73 };
const BATH = { lat: 51.38, lon: -2.36 };

/** A provider that records calls and answers from a function. */
class FakeProvider implements RoutingProvider {
  readonly calls: Array<{ from: LatLon; to: LatLon; profile: RouteProfile }> = [];
  active = 0;
  maxActive = 0;
  private gates: Array<() => void> = [];

  constructor(
    readonly id = "fake",
    private readonly answer: (from: LatLon, to: LatLon, n: number) => RouteResult | null | Error = (from, to) => ({
      distanceMeters: Math.round(Math.abs(from.lon - to.lon) * 70_000),
      durationSeconds: 60,
      geometry: null,
      crossings: [],
    }),
    private readonly gated = false,
  ) {}

  /** Lets the oldest waiting call finish (when gated). */
  release(): void {
    this.gates.shift()?.();
  }

  async route(from: LatLon, to: LatLon, profile: RouteProfile): Promise<RouteResult | null> {
    this.calls.push({ from, to, profile });
    const n = this.calls.length;
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.gated) await new Promise<void>((r) => this.gates.push(r));
      else await Promise.resolve();
      const a = this.answer(from, to, n);
      if (a instanceof Error) throw a;
      return a;
    } finally {
      this.active--;
    }
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("CachedLegService", () => {
  it("returns one leg per consecutive pair, in order", async () => {
    const provider = new FakeProvider();
    const service = new CachedLegService(provider, new InMemoryLegCacheRepository());
    const legs = await service.legs([ANTWERP, CANTERBURY, RYE, ANTWERP], "driving");
    expect(legs).toHaveLength(3);
    expect(provider.calls.map((c) => [c.from, c.to])).toEqual([
      [ANTWERP, CANTERBURY],
      [CANTERBURY, RYE],
      [RYE, ANTWERP],
    ]);
    expect(legs[0]!.distanceMeters).toBe(Math.round(Math.abs(ANTWERP.lon - CANTERBURY.lon) * 70_000));
  });

  it("returns no legs for fewer than two points", async () => {
    const provider = new FakeProvider();
    const service = new CachedLegService(provider, new InMemoryLegCacheRepository());
    expect(await service.legs([], "driving")).toEqual([]);
    expect(await service.legs([ANTWERP], "driving")).toEqual([]);
    expect(provider.calls).toHaveLength(0);
  });

  it("serves repeat requests from the cache", async () => {
    const provider = new FakeProvider();
    const cache = new InMemoryLegCacheRepository();
    const service = new CachedLegService(provider, cache);
    const first = await service.legs([ANTWERP, CANTERBURY, RYE], "driving");
    const second = await service.legs([ANTWERP, CANTERBURY, RYE], "driving");
    expect(second).toEqual(first);
    expect(provider.calls).toHaveLength(2);
    expect(cache.rows.size).toBe(2);
    // A new service over the same cache (a restart) asks nothing either.
    const fresh = new FakeProvider();
    expect(await new CachedLegService(fresh, cache).legs([ANTWERP, CANTERBURY, RYE], "driving")).toEqual(first);
    expect(fresh.calls).toHaveLength(0);
  });

  it("asks only for the misses when part of the route is cached", async () => {
    const provider = new FakeProvider();
    const service = new CachedLegService(provider, new InMemoryLegCacheRepository());
    await service.legs([ANTWERP, CANTERBURY], "driving");
    await service.legs([ANTWERP, CANTERBURY, BATH], "driving");
    expect(provider.calls.map((c) => c.to)).toEqual([CANTERBURY, BATH]);
  });

  it("dedupes identical pairs within one call", async () => {
    const provider = new FakeProvider();
    const service = new CachedLegService(provider, new InMemoryLegCacheRepository());
    const legs = await service.legs([ANTWERP, CANTERBURY, ANTWERP, CANTERBURY], "driving");
    expect(legs).toHaveLength(3);
    expect(legs[2]).toEqual(legs[0]);
    expect(provider.calls).toHaveLength(2); // A→C and C→A
  });

  it("treats A→B and B→A, and driving and cycling, as different legs", async () => {
    const provider = new FakeProvider();
    const cache = new InMemoryLegCacheRepository();
    const service = new CachedLegService(provider, cache);
    await service.legs([ANTWERP, CANTERBURY], "driving");
    await service.legs([CANTERBURY, ANTWERP], "driving");
    await service.legs([ANTWERP, CANTERBURY], "cycling");
    expect(provider.calls).toHaveLength(3);
    expect(cache.rows.size).toBe(3);
  });

  it("rounds coordinates to 5 decimals for the key and for the provider", async () => {
    const provider = new FakeProvider();
    const cache = new InMemoryLegCacheRepository();
    const service = new CachedLegService(provider, cache);
    await service.legs([{ lat: 51.221114, lon: 4.399712 }, { lat: 51.280031, lon: 1.080249 }], "driving");
    expect(provider.calls[0]!.from).toEqual({ lat: 51.22111, lon: 4.39971 });
    expect(provider.calls[0]!.to).toEqual({ lat: 51.28003, lon: 1.08025 });
    // Within rounding of the same point: a cache hit.
    await service.legs([{ lat: 51.2211141, lon: 4.3997119 }, { lat: 51.280029, lon: 1.080251 }], "driving");
    expect(provider.calls).toHaveLength(1);
    expect([...cache.rows.values()][0]).toMatchObject({ fromLat: 51.22111, fromLon: 4.39971, toLat: 51.28003, toLon: 1.08025 });
  });

  it("answers 0 for a leg from a point to itself without asking", async () => {
    const provider = new FakeProvider();
    const service = new CachedLegService(provider, new InMemoryLegCacheRepository());
    expect(await service.legs([ANTWERP, ANTWERP], "driving")).toEqual([
      { distanceMeters: 0, durationSeconds: 0, geometry: null, crossings: [] },
    ]);
    expect(provider.calls).toHaveLength(0);
  });

  it("ignores cached legs from another provider and replaces them", async () => {
    const cache = new InMemoryLegCacheRepository();
    await new CachedLegService(new FakeProvider("fixture"), cache).legs([ANTWERP, CANTERBURY], "driving");
    const real = new FakeProvider("osrm", () => ({ distanceMeters: 1, durationSeconds: 2, geometry: "x", crossings: [] }));
    const legs = await new CachedLegService(real, cache).legs([ANTWERP, CANTERBURY], "driving");
    expect(real.calls).toHaveLength(1);
    expect(legs[0]).toEqual({ distanceMeters: 1, durationSeconds: 2, geometry: "x", crossings: [] });
    expect([...cache.rows.values()].map((r) => r.provider)).toEqual(["osrm"]);
  });

  it("fetches again a row cached before legs had crossings, and stores the new one", async () => {
    const cache = new InMemoryLegCacheRepository();
    const key = { profile: "driving" as const, fromLat: ANTWERP.lat, fromLon: ANTWERP.lon, toLat: CANTERBURY.lat, toLon: CANTERBURY.lon };
    // What a row from before the migration reads as: detail 0, no crossings.
    await cache.save({ ...key, distanceMeters: 295_774, durationSeconds: 12_807, geometry: "old", crossings: null, provider: "osrm", detail: 0 });
    const tunnel = { kind: "train" as const, distanceMeters: 58_480.5, durationSeconds: 2114.8, name: "Le Shuttle" };
    const provider = new FakeProvider("osrm", () => ({ distanceMeters: 295_774.2, durationSeconds: 12_806.7, geometry: "new", crossings: [tunnel] }));
    const service = new CachedLegService(provider, cache);
    const [leg] = await service.legs([ANTWERP, CANTERBURY], "driving");
    expect(provider.calls).toHaveLength(1);
    expect(leg!.crossings).toEqual([tunnel]);
    expect([...cache.rows.values()][0]).toMatchObject({ detail: LEG_DETAIL, crossings: [tunnel], geometry: "new" });
    // Now current: served from the cache.
    await service.legs([ANTWERP, CANTERBURY], "driving");
    expect(provider.calls).toHaveLength(1);
  });

  it("stores 'crossings unknown' as it is and does not ask again", async () => {
    const cache = new InMemoryLegCacheRepository();
    const provider = new FakeProvider("fixture", () => ({ distanceMeters: 5, durationSeconds: 5, geometry: null, crossings: null }));
    const service = new CachedLegService(provider, cache);
    expect((await service.legs([ANTWERP, CANTERBURY], "driving"))[0]!.crossings).toBeNull();
    expect((await service.legs([ANTWERP, CANTERBURY], "driving"))[0]!.crossings).toBeNull();
    expect(provider.calls).toHaveLength(1);
    expect([...cache.rows.values()][0]).toMatchObject({ crossings: null, detail: LEG_DETAIL });
  });

  it("does not store 'no route', remembers it briefly, and asks again after the TTL", async () => {
    let t = 0;
    const provider = new FakeProvider("fake", () => null);
    const cache = new InMemoryLegCacheRepository();
    const service = new CachedLegService(provider, cache, { noRouteTtlMs: 1000, now: () => t });
    expect(await service.legs([ANTWERP, CANTERBURY], "driving")).toEqual([null]);
    expect(cache.rows.size).toBe(0);
    t = 999;
    expect(await service.legs([ANTWERP, CANTERBURY], "driving")).toEqual([null]);
    expect(provider.calls).toHaveLength(1);
    t = 1000;
    expect(await service.legs([ANTWERP, CANTERBURY], "driving")).toEqual([null]);
    expect(provider.calls).toHaveLength(2);
  });

  it("keeps at most `concurrency` provider calls in flight, starting them in order", async () => {
    const provider = new FakeProvider("fake", undefined, true);
    const service = new CachedLegService(provider, new InMemoryLegCacheRepository(), { concurrency: 2 });
    const points = [ANTWERP, CANTERBURY, RYE, BATH, { lat: 52, lon: 0 }, { lat: 53, lon: -1 }];
    const pending = service.legs(points, "driving");
    for (let i = 0; i < 5; i++) {
      await tick();
      expect(provider.active).toBeLessThanOrEqual(2);
      provider.release();
    }
    const legs = await pending;
    expect(legs).toHaveLength(5);
    expect(provider.maxActive).toBe(2);
    expect(provider.calls.map((c) => c.from)).toEqual(points.slice(0, 5));
  });

  it("shares the limit and in-flight requests between concurrent calls", async () => {
    const provider = new FakeProvider("fake", undefined, true);
    const service = new CachedLegService(provider, new InMemoryLegCacheRepository(), { concurrency: 1 });
    const a = service.legs([ANTWERP, CANTERBURY, RYE], "driving");
    const b = service.legs([ANTWERP, CANTERBURY, BATH], "driving");
    for (let i = 0; i < 4; i++) {
      await tick();
      expect(provider.active).toBeLessThanOrEqual(1);
      provider.release();
    }
    await Promise.all([a, b]);
    // ANTWERP→CANTERBURY was asked once for both calls.
    expect(provider.calls).toHaveLength(3);
  });

  it("propagates GeoUnavailableError, keeps what was fetched, and skips the rest", async () => {
    const down = new GeoUnavailableError("OSRM is not working right now");
    const provider = new FakeProvider("fake", (_f, _t, n) => (n === 2 ? down : { distanceMeters: n, durationSeconds: n, geometry: null, crossings: [] }));
    const cache = new InMemoryLegCacheRepository();
    const service = new CachedLegService(provider, cache, { concurrency: 1 });
    await expect(service.legs([ANTWERP, CANTERBURY, RYE, BATH, ANTWERP], "driving")).rejects.toBe(down);
    expect(provider.calls).toHaveLength(2); // legs 3 and 4 never asked
    expect(cache.rows.size).toBe(1); // leg 1 kept
  });

  it("wraps other provider errors in GeoUnavailableError", async () => {
    const provider = new FakeProvider("fake", () => new Error("socket hang up"));
    const service = new CachedLegService(provider, new InMemoryLegCacheRepository());
    const err = (await service.legs([ANTWERP, CANTERBURY], "driving").catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GeoUnavailableError);
    expect(err.message).toBe("Routing with fake failed: socket hang up");
  });

  it("lets cache failures through as they are", async () => {
    const broken: LegCacheRepository = {
      findMany: async () => {
        throw new Error("database is locked");
      },
      save: async () => {},
    };
    const service = new CachedLegService(new FakeProvider(), broken);
    await expect(service.legs([ANTWERP, CANTERBURY], "driving")).rejects.toThrow("database is locked");
  });

  it("rejects a nonsensical concurrency", () => {
    expect(() => new CachedLegService(new FakeProvider(), new InMemoryLegCacheRepository(), { concurrency: 0 })).toThrow(
      /at least 1/,
    );
  });
});

describe("UnconfiguredLegService", () => {
  it("throws GeoUnavailableError with the configured message", async () => {
    const service = new UnconfiguredLegService("Set ORS_API_KEY.");
    await expect(service.legs([ANTWERP, CANTERBURY])).rejects.toThrow(new GeoUnavailableError("Set ORS_API_KEY."));
    expect(await service.legs([ANTWERP])).toEqual([]);
  });
});

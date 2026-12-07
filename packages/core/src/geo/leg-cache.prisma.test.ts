import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LEG_DETAIL } from "./leg-cache.js";
import { PrismaLegCacheRepository } from "./leg-cache.prisma.js";
import { CachedLegService } from "./leg-service.js";
import { FixtureRouting } from "./fixture.js";
import { createTestSqlite } from "./test-sqlite.js";

// Against a real SQLite file with the real migrations, so the unique key and
// float equality behave as they will in production.
describe("PrismaLegCacheRepository", () => {
  let db: ReturnType<typeof createTestSqlite>;
  let repo: PrismaLegCacheRepository;

  beforeAll(() => {
    db = createTestSqlite();
    repo = new PrismaLegCacheRepository(db.prisma);
  }, 60_000);
  afterAll(async () => {
    await db?.cleanup();
  });

  const key = { profile: "driving" as const, fromLat: 51.22111, fromLon: 4.39971, toLat: 51.28003, toLon: 1.08025 };
  const current = { crossings: [], detail: LEG_DETAIL };

  it("round-trips crossings, an empty list and 'unknown' (null)", async () => {
    const k = { ...key, toLat: 40 };
    const crossings = [
      { kind: "train" as const, distanceMeters: 58_480.5, durationSeconds: 2114.8, name: "Le Shuttle" },
      { kind: "ferry" as const, distanceMeters: 520, durationSeconds: 300 },
    ];
    await repo.save({ ...k, distanceMeters: 9, durationSeconds: 9, geometry: null, provider: "osrm", crossings, detail: LEG_DETAIL });
    expect((await repo.findMany([k]))[0]).toMatchObject({ crossings, detail: LEG_DETAIL });
    await repo.save({ ...k, distanceMeters: 9, durationSeconds: 9, geometry: null, provider: "osrm", crossings: [], detail: LEG_DETAIL });
    expect((await repo.findMany([k]))[0]!.crossings).toEqual([]);
    await repo.save({ ...k, distanceMeters: 9, durationSeconds: 9, geometry: null, provider: "fixture", crossings: null, detail: LEG_DETAIL });
    expect((await repo.findMany([k]))[0]).toMatchObject({ crossings: null, detail: LEG_DETAIL });
  });

  it("reads a row whose crossings cannot be parsed as stale", async () => {
    const k = { ...key, toLat: 41 };
    await repo.save({ ...k, distanceMeters: 9, durationSeconds: 9, geometry: null, provider: "osrm", ...current });
    await db.prisma.legCache.updateMany({ where: { toLat: 41 }, data: { crossings: [{ kind: "rowing boat" }] } });
    expect((await repo.findMany([k]))[0]).toMatchObject({ crossings: null, detail: 0 });
  });

  it("saves, finds and replaces a leg by its key", async () => {
    expect(await repo.findMany([key])).toEqual([]);
    await repo.save({ ...key, distanceMeters: 300_000, durationSeconds: 12_000, geometry: "abc", provider: "osrm", ...current });
    const [row] = await repo.findMany([key]);
    expect(row).toMatchObject({ ...key, distanceMeters: 300_000, durationSeconds: 12_000, geometry: "abc", provider: "osrm", ...current });
    expect(row!.fetchedAt).toBeInstanceOf(Date);

    await repo.save({ ...key, distanceMeters: 1, durationSeconds: 2, geometry: null, provider: "openrouteservice", ...current });
    const rows = await repo.findMany([key]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ distanceMeters: 1, durationSeconds: 2, geometry: null, provider: "openrouteservice", ...current });
  });

  it("keeps directions and profiles apart", async () => {
    const back = { ...key, fromLat: key.toLat, fromLon: key.toLon, toLat: key.fromLat, toLon: key.fromLon };
    const cycling = { ...key, profile: "cycling" as const };
    await repo.save({ ...back, distanceMeters: 5, durationSeconds: 5, geometry: null, provider: "osrm", ...current });
    await repo.save({ ...cycling, distanceMeters: 7, durationSeconds: 7, geometry: null, provider: "osrm", ...current });
    const rows = await repo.findMany([key, back, cycling]);
    expect(rows).toHaveLength(3);
    expect(await repo.findMany([back])).toMatchObject([{ distanceMeters: 5 }]);
  });

  it("finds many keys at once (more than one chunk)", async () => {
    const keys = Array.from({ length: 320 }, (_, i) => ({ ...key, toLat: 50 + i / 1000 }));
    for (const k of keys.slice(0, 5)) {
      await repo.save({ ...k, distanceMeters: k.toLat, durationSeconds: 1, geometry: null, provider: "osrm", ...current });
    }
    const rows = await repo.findMany(keys);
    expect(rows.map((r) => r.toLat).sort()).toEqual(keys.slice(0, 5).map((k) => k.toLat).sort());
  });

  it("serves a CachedLegService across restarts", async () => {
    const fixture = { places: [], routes: [] };
    const points = [
      { lat: 53.959965, lon: -1.0815361 },
      { lat: 55.9533456, lon: -3.1883749 },
    ];
    const first = await new CachedLegService(new FixtureRouting(fixture), repo).legs(points, "driving");
    let asked = 0;
    const counting = new FixtureRouting(fixture);
    const original = counting.route.bind(counting);
    counting.route = (...args) => {
      asked++;
      return original(...args);
    };
    const second = await new CachedLegService(counting, new PrismaLegCacheRepository(db.prisma)).legs(points, "driving");
    expect(second).toEqual(first);
    expect(asked).toBe(0);
  });
});

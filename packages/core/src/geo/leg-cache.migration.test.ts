import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import { PrismaLegCacheRepository } from "./leg-cache.prisma.js";
import { CachedLegService } from "./leg-service.js";
import type { RoutingProvider } from "./types.js";

// An installation from before crossings: a database made with the earlier
// migrations, with legs in its cache. The crossings migration must apply to
// it, and those legs must be fetched again (to gain their crossings) instead
// of being read as "all driving".

const coreDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaBin = join(coreDir, "node_modules", ".bin", "prisma");
const CROSSINGS_MIGRATION = "20261207120000_leg_crossings";

describe("the leg_crossings migration on an existing database", () => {
  const dir = mkdtempSync(join(tmpdir(), "tab-migrate-"));
  const url = `file:${join(dir, "test.db")}`;
  let prisma: PrismaClient | undefined;
  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Copies the schema and the migrations up to (not including) `until`, then deploys them. */
  function deploy(until?: string) {
    const migrations = join(dir, "prisma", "migrations");
    rmSync(join(dir, "prisma"), { recursive: true, force: true });
    cpSync(join(coreDir, "prisma", "schema.prisma"), join(dir, "prisma", "schema.prisma"));
    for (const entry of readdirSync(join(coreDir, "prisma", "migrations"))) {
      if (until && entry >= until && entry !== "migration_lock.toml") continue;
      cpSync(join(coreDir, "prisma", "migrations", entry), join(migrations, entry), { recursive: true });
    }
    execFileSync(prismaBin, ["migrate", "deploy", "--schema", join(dir, "prisma", "schema.prisma")], {
      cwd: coreDir,
      env: { ...process.env, DATABASE_URL: url },
      stdio: "pipe",
    });
  }

  it("applies cleanly, keeps the cached legs, and gets them fetched again", async () => {
    deploy(CROSSINGS_MIGRATION);
    prisma = new PrismaClient({ datasources: { db: { url } } });
    // The old table has no crossings or detail columns; write as the old code did.
    await prisma.$executeRawUnsafe(
      `INSERT INTO "LegCache" ("id", "profile", "fromLat", "fromLon", "toLat", "toLon", "distanceMeters", "durationSeconds", "geometry", "provider", "fetchedAt")
       VALUES ('old1', 'driving', 51.22111, 4.39971, 51.28003, 1.08025, 295774.2, 12806.7, 'abc', 'osrm', CURRENT_TIMESTAMP)`,
    );
    await prisma.$disconnect();

    deploy();
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const repo = new PrismaLegCacheRepository(prisma);
    const key = { profile: "driving" as const, fromLat: 51.22111, fromLon: 4.39971, toLat: 51.28003, toLon: 1.08025 };
    const [old] = await repo.findMany([key]);
    expect(old).toMatchObject({ distanceMeters: 295774.2, geometry: "abc", crossings: null, detail: 0 });

    const tunnel = { kind: "train" as const, distanceMeters: 58_480.5, durationSeconds: 2114.8, name: "Le Shuttle" };
    let asked = 0;
    const osrm: RoutingProvider = {
      id: "osrm",
      route: async () => {
        asked++;
        return { distanceMeters: 295_774.2, durationSeconds: 12_806.7, geometry: "abc", crossings: [tunnel] };
      },
    };
    const service = new CachedLegService(osrm, repo);
    const points = [
      { lat: key.fromLat, lon: key.fromLon },
      { lat: key.toLat, lon: key.toLon },
    ];
    expect((await service.legs(points, "driving"))[0]!.crossings).toEqual([tunnel]);
    expect(asked).toBe(1);
    // Saved over the old row (same key), now current: no further requests.
    expect(await prisma.legCache.count()).toBe(1);
    expect((await new CachedLegService(osrm, repo).legs(points, "driving"))[0]!.crossings).toEqual([tunnel]);
    expect(asked).toBe(1);
  }, 120_000);
});

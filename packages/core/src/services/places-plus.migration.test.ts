import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeGeocoder } from "../testing/fake-geocoder.js";
import { FakeLegService } from "../testing/fake-legs.js";
import type { Actor } from "../tools/types.js";
import { createServices } from "./create-services.js";
import type { Services } from "./types.js";

// An installation from before stars, regions and pictures (decision 55): a
// starred place becomes 3 stars, the rest 0; regions start "not looked up";
// a change logged with the old place snapshot (`starred`) can still be
// undone, its star read as 3.

const coreDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaBin = join(coreDir, "node_modules", ".bin", "prisma");
const MIGRATION = "20261214090000_places_plus";
const me: Actor = { kind: "person", label: "Ann" };

const BATH = [51.38106, -2.35901] as const;
const YORK = [53.95996, -1.08729] as const;

describe("the places-plus migration on an existing database", () => {
  const dir = mkdtempSync(join(tmpdir(), "tab-migrate-places-plus-"));
  const url = `file:${join(dir, "test.db")}`;
  let prisma: PrismaClient | undefined;
  let services: Services;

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

  const created = Date.UTC(2026, 11, 10);
  const old = (sql: string, ...values: unknown[]) => prisma!.$executeRawUnsafe(sql, ...values);
  /** A place snapshot as the code before stars wrote it. */
  const oldSnapshot = (starred: boolean) => ({
    id: "p-bath",
    tripId: "t1",
    name: "Bath",
    lat: BATH[0],
    lon: BATH[1],
    description: "Roman baths.",
    starred,
    createdAt: new Date(created).toISOString(),
    ideas: [],
    comments: [],
  });

  beforeAll(async () => {
    deploy(MIGRATION);
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await old(
      `INSERT INTO "Trip" ("id","title","originName","originLat","originLon","totalNights","interests","constraints","createdAt","updatedAt")
       VALUES ('t1','UK','Ghent',51.05,3.72,7,'[]','[]',?,?)`,
      created, created,
    );
    await old(
      `INSERT INTO "Place" ("id","tripId","name","lat","lon","description","starred","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`,
      "p-bath", "t1", "Bath", BATH[0], BATH[1], "Roman baths.", 0, created, created,
    );
    await old(
      `INSERT INTO "Place" ("id","tripId","name","lat","lon","description","starred","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`,
      "p-york", "t1", "York", YORK[0], YORK[1], "", 1, created, created,
    );
    // The old code un-starring Bath, in the v2 snapshot format of then.
    await old(
      `INSERT INTO "Change" ("id","tripId","actorKind","actorLabel","action","summary","before","after","createdAt")
       VALUES ('ch-unstar','t1','person','Ann','update_place','Unstarred Bath',?,?,?)`,
      JSON.stringify({ v: 2, itineraries: {}, places: { "p-bath": oldSnapshot(true) } }),
      JSON.stringify({ v: 2, itineraries: {}, places: { "p-bath": oldSnapshot(false) } }),
      created + 1000,
    );
    await prisma.$disconnect();

    deploy();
    prisma = new PrismaClient({ datasources: { db: { url } } });
    services = createServices({ prisma, legs: new FakeLegService(), geocoder: new FakeGeocoder() });
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it("turns starred into 3 stars and leaves regions and pictures empty", async () => {
    const places = await services.places.list("t1");
    expect(places.map((p) => [p.name, p.stars, p.starred, p.region, p.country, p.image])).toEqual([
      ["York", 3, true, "", "", null],
      ["Bath", 0, false, "", "", null],
    ]);
    const bath = await services.places.get("p-bath");
    expect(bath).toMatchObject({ coverImageUrl: null, images: [], hiddenImages: [] });
    const rows = await prisma!.$queryRawUnsafe<Array<{ regionSource: string; hiddenImageUrls: string }>>(
      `SELECT "regionSource", "hiddenImageUrls" FROM "Place" ORDER BY "id"`,
    );
    expect(rows).toEqual([
      { regionSource: "", hiddenImageUrls: "[]" },
      { regionSource: "", hiddenImageUrls: "[]" },
    ]);
  });

  it("undoes a change logged with the old snapshot, reading its star as 3", async () => {
    const outcome = await services.changes.undo("t1", me);
    expect(outcome).toMatchObject({ undone: { id: "ch-unstar" } });
    expect(await services.places.get("p-bath")).toMatchObject({ stars: 3, starred: true, description: "Roman baths.", region: "" });
  });

  it("has the picture cache table", async () => {
    expect(await prisma!.placeImageCache.count()).toBe(0);
  });
});

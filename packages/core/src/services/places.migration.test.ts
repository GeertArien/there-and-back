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

// An installation from before places (decision 48): a database made with the
// earlier migrations and filled the way the old code wrote it. The places
// migration must apply to it, turn stops at the same spot into one place per
// trip, merge their ideas, keep every stop id, and leave old changes in the
// log without letting them be undone.

const coreDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaBin = join(coreDir, "node_modules", ".bin", "prisma");
const PLACES_MIGRATION = "20261208090000_places";
const me: Actor = { kind: "person", label: "Ann" };

const BATH = [51.38106, -2.35901] as const;
const CANTERBURY = [51.28003, 1.08025] as const;
const YORK = [53.95996, -1.08729] as const;
const GHENT = [51.05434, 3.71742] as const;

describe("the places migration on an existing database", () => {
  const dir = mkdtempSync(join(tmpdir(), "tab-migrate-places-"));
  const url = `file:${join(dir, "test.db")}`;
  let prisma: PrismaClient | undefined;
  let services: Services;
  const legs = new FakeLegService();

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

  // Old rows, as the old code wrote them: dates as milliseconds, booleans as 0/1.
  let clock = Date.UTC(2026, 11, 1);
  const at = () => (clock += 60_000);

  async function old(sql: string, ...values: unknown[]) {
    await prisma!.$executeRawUnsafe(sql, ...values);
  }
  const trip = (id: string, title: string) =>
    old(
      `INSERT INTO "Trip" ("id","title","originName","originLat","originLon","totalNights","interests","constraints","createdAt","updatedAt")
       VALUES (?,?,?,?,?,?,'[]','[]',?,?)`,
      id, title, "Ghent", GHENT[0], GHENT[1], 7, at(), clock,
    );
  const itinerary = (id: string, tripId: string, name: string, position: number, chosen = false) =>
    old(
      `INSERT INTO "Itinerary" ("id","tripId","name","theme","chosen","createdBy","position","createdAt","updatedAt")
       VALUES (?,?,?,'',?,'ai',?,?,?)`,
      id, tripId, name, chosen ? 1 : 0, position, at(), clock,
    );
  const stop = (id: string, itineraryId: string, placeName: string, [lat, lon]: readonly [number, number], nights: number, position: number, reason: string) =>
    old(
      `INSERT INTO "Stop" ("id","itineraryId","placeName","lat","lon","nights","position","reason","createdAt","updatedAt")
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      id, itineraryId, placeName, lat, lon, nights, position, reason, at(), clock,
    );
  const idea = (id: string, stopId: string, title: string, position: number, link: string | null = null, bookAhead = false) =>
    old(
      `INSERT INTO "Idea" ("id","stopId","title","note","link","bookAhead","position","createdAt","updatedAt")
       VALUES (?,?,?,'',?,?,?,?,?)`,
      id, stopId, title, link, bookAhead ? 1 : 0, position, at(), clock,
    );

  beforeAll(async () => {
    deploy(PLACES_MIGRATION);
    prisma = new PrismaClient({ datasources: { db: { url } } });

    await trip("t1", "UK");
    await itinerary("A", "t1", "Southern Coasts", 0);
    await itinerary("B", "t1", "Wales", 1);
    await itinerary("C", "t1", "Coast and Wales", 2, true);
    // Canterbury in all three, Bath in all three (once under another name), York in one.
    await stop("sA1", "A", "Canterbury", CANTERBURY, 2, 0, "Cathedral.");
    await stop("sA2", "A", "Bath", BATH, 3, 1, "Roman Baths and Georgian crescents.");
    await stop("sA3", "A", "York", YORK, 2, 2, "");
    await stop("sB1", "B", "Canterbury", CANTERBURY, 3, 0, "");
    await stop("sB2", "B", "Bath", BATH, 4, 1, "Baths.");
    await stop("sC1", "C", "Bath Spa", BATH, 5, 0, "A spa town with hot springs, the Roman Baths and long Georgian crescents.");
    await stop("sC2", "C", "Canterbury", CANTERBURY, 2, 1, "Kent.");
    // Ideas, with copies made by mixing (same title, any case, and same link).
    await idea("iA1", "sA2", "Roman Baths", 0, "https://www.romanbaths.co.uk", true);
    await idea("iA2", "sA2", "Royal Crescent", 1);
    await idea("iB1", "sB2", " roman baths", 0, "https://www.romanbaths.co.uk", true);
    await idea("iB2", "sB2", "Thermae Bath Spa", 1, "https://www.thermaebathspa.com");
    await idea("iC1", "sC1", "Royal crescent", 0);
    await idea("iC2", "sC1", "Roman Baths", 1, "https://example.com/other-page");
    await idea("iC3", "sC2", "Cathedral", 0);
    // Another trip with its own Bath: never merged across trips.
    await trip("t2", "Other");
    await itinerary("D", "t2", "Short", 0);
    await stop("sD1", "D", "Bath", BATH, 1, 0, "Other trip.");
    await idea("iD1", "sD1", "Roman Baths", 0, "https://www.romanbaths.co.uk");
    // A change logged by the old code, in the old snapshot shape.
    await old(
      `INSERT INTO "Change" ("id","tripId","actorKind","actorLabel","action","summary","before","after","createdAt")
       VALUES ('ch-old','t1','person','Ann','update_stop','Changed Bath to 3 nights in "Southern Coasts"',?,?,?)`,
      JSON.stringify({ itineraries: { A: { id: "A", stops: [{ id: "sA2", placeName: "Bath", nights: 2, ideas: [] }] } } }),
      JSON.stringify({ itineraries: { A: { id: "A", stops: [{ id: "sA2", placeName: "Bath", nights: 3, ideas: [] }] } } }),
      at(),
    );
    await prisma.$disconnect();

    deploy();
    prisma = new PrismaClient({ datasources: { db: { url } } });
    services = createServices({ prisma, legs, geocoder: new FakeGeocoder() });
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it("makes one place per trip and spot, named by the most common name, described by the longest reason", async () => {
    const places = await services.places.list("t1");
    expect(places.map((p) => [p.name, p.lat, p.lon, p.starred])).toEqual([
      ["Bath", ...BATH, false],
      ["Canterbury", ...CANTERBURY, false],
      ["York", ...YORK, false],
    ]);
    const [bath, canterbury, york] = places;
    expect(bath!.description).toBe("A spa town with hot springs, the Roman Baths and long Georgian crescents.");
    expect(canterbury!.description).toBe("Cathedral.");
    expect(york!.description).toBe("");
    expect(bath!.usedIn.map((u) => (u.as === "stop" ? [u.itineraryId, u.stopId, u.nights] : u))).toEqual([["A", "sA2", 3], ["B", "sB2", 4], ["C", "sC1", 5]]);
    expect(bath!.id).toMatch(/^c[0-9a-f]{24}$/);
    // The other trip has a Bath of its own.
    const [otherBath] = await services.places.list("t2");
    expect(otherBath).toMatchObject({ name: "Bath", description: "Other trip.", usedIn: [{ stopId: "sD1" }] });
    expect(otherBath!.id).not.toBe(bath!.id);
    expect((await services.places.get(otherBath!.id)).ideas.map((i) => i.id)).toEqual(["iD1"]);
  });

  it("keeps every stop with its id, nights and position, at its place", async () => {
    const stops = await prisma!.stop.findMany({ orderBy: [{ itineraryId: "asc" }, { position: "asc" }], include: { place: true } });
    expect(stops.map((s) => [s.id, s.itineraryId, s.position, s.nights, s.place.name])).toEqual([
      ["sA1", "A", 0, 2, "Canterbury"],
      ["sA2", "A", 1, 3, "Bath"],
      ["sA3", "A", 2, 2, "York"],
      ["sB1", "B", 0, 3, "Canterbury"],
      ["sB2", "B", 1, 4, "Bath"],
      ["sC1", "C", 0, 5, "Bath"],
      ["sC2", "C", 1, 2, "Canterbury"],
      ["sD1", "D", 0, 1, "Bath"],
    ]);
  });

  it("moves the ideas to the place, drops the copies and keeps the first of each", async () => {
    const bath = (await services.places.list("t1")).find((p) => p.name === "Bath")!;
    const { ideas } = await services.places.get(bath.id);
    expect(ideas.map((i) => [i.id, i.title, i.link, i.bookAhead, i.position])).toEqual([
      ["iA1", "Roman Baths", "https://www.romanbaths.co.uk", true, 0],
      ["iA2", "Royal Crescent", null, false, 1],
      ["iB2", "Thermae Bath Spa", "https://www.thermaebathspa.com", false, 2],
      // Another link: another idea.
      ["iC2", "Roman Baths", "https://example.com/other-page", false, 3],
    ]);
    expect(await prisma!.idea.count()).toBe(6);
  });

  it("derives the same route as before: each stop at its old coordinates, the legs from those", async () => {
    const c = await services.itineraries.get("C");
    expect(c).toMatchObject({ chosen: true, name: "Coast and Wales" });
    expect(c.stops.map((s) => [s.id, s.placeName, s.lat, s.lon, s.nights])).toEqual([
      ["sC1", "Bath", ...BATH, 5],
      ["sC2", "Canterbury", ...CANTERBURY, 2],
    ]);
    const points = [GHENT, BATH, CANTERBURY, GHENT].map(([lat, lon]) => ({ lat, lon }));
    expect(c.summary.legs.map((l) => l.distanceKm)).toEqual(
      points.slice(1).map((to, i) => Math.round(legs.route(points[i]!, to, "driving")!.distanceMeters / 100) / 10),
    );
    expect(c.summary.bookAhead.map((b) => (b.type === "idea" ? [b.stopId, b.ideaId] : b))).toEqual([["sC1", "iA1"]]);
    expect((await services.trips.get("t1")).itineraries.find((it) => it.id === "C")!.chosen).toBe(true);
  });

  it("refuses to undo a change made before places, and undoes new changes", async () => {
    const before = await services.itineraries.get("A");
    await expect(services.changes.undo("t1", me)).rejects.toMatchObject({
      code: "conflict",
      message: 'That change ("Changed Bath to 3 nights in "Southern Coasts"") was made before places were introduced; it can no longer be undone.',
    });
    await expect(services.changes.undo("t1", me, "ch-old")).rejects.toMatchObject({ code: "conflict" });
    expect(await services.itineraries.get("A")).toEqual(before);

    const bath = before.stops[1]!.placeId;
    await services.places.update(me, bath, { starred: true });
    await services.stops.update(me, "sA2", { nights: 1 });
    expect((await services.itineraries.get("A")).stops[1]).toMatchObject({ starred: true, nights: 1 });
    await services.changes.undo("t1", me);
    await services.changes.undo("t1", me);
    expect(await services.itineraries.get("A")).toEqual(before);
    await expect(services.changes.undo("t1", me)).rejects.toMatchObject({ code: "conflict" });
  });
});

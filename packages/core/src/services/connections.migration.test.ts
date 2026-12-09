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

// An installation from before chosen connections (decision 58): the new table
// starts empty and no other data moves, so stops keep their ids, positions
// and nights; a change logged with the old itinerary snapshot (no
// `connections`) can still be undone; and the trip can still be deleted.

const coreDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaBin = join(coreDir, "node_modules", ".bin", "prisma");
const MIGRATION = "20261216090000_connections";
const me: Actor = { kind: "person", label: "Ann" };

const BATH = [51.38106, -2.35901] as const;
const YORK = [53.95996, -1.08729] as const;

describe("the connections migration on an existing database", () => {
  const dir = mkdtempSync(join(tmpdir(), "tab-migrate-connections-"));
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

  const created = Date.UTC(2026, 11, 14);
  const iso = new Date(created).toISOString();
  const old = (sql: string, ...values: unknown[]) => prisma!.$executeRawUnsafe(sql, ...values);
  /** The itinerary snapshot as the code before connections wrote it. */
  const oldSnapshot = (bathNights: number) => ({
    id: "i1",
    tripId: "t1",
    name: "A",
    theme: "",
    chosen: false,
    copiedFromId: null,
    createdBy: "person",
    position: 0,
    createdAt: iso,
    stops: [
      { id: "s-bath", itineraryId: "i1", placeId: "p-bath", nights: bathNights, position: 0, createdAt: iso },
      { id: "s-york", itineraryId: "i1", placeId: "p-york", nights: 2, position: 1, createdAt: iso },
    ],
  });

  beforeAll(async () => {
    deploy(MIGRATION);
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await old(
      `INSERT INTO "Trip" ("id","title","originName","originLat","originLon","totalNights","interests","constraints","createdAt","updatedAt")
       VALUES ('t1','UK','Ghent',51.05,3.72,5,'[]','[]',?,?)`,
      created, created,
    );
    for (const [id, name, [lat, lon]] of [["p-bath", "Bath", BATH], ["p-york", "York", YORK]] as const) {
      await old(
        `INSERT INTO "Place" ("id","tripId","name","lat","lon","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
        id, "t1", name, lat, lon, created, created,
      );
    }
    await old(
      `INSERT INTO "Itinerary" ("id","tripId","name","theme","chosen","createdBy","position","createdAt","updatedAt")
       VALUES ('i1','t1','A','',0,'person',0,?,?)`,
      created, created,
    );
    await old(
      `INSERT INTO "Stop" ("id","itineraryId","placeId","nights","position","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
      "s-bath", "i1", "p-bath", 3, 0, created, created,
    );
    await old(
      `INSERT INTO "Stop" ("id","itineraryId","placeId","nights","position","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?)`,
      "s-york", "i1", "p-york", 2, 1, created, created,
    );
    // The old code changing Bath from 2 nights to 3.
    await old(
      `INSERT INTO "Change" ("id","tripId","actorKind","actorLabel","action","summary","before","after","createdAt")
       VALUES ('ch-nights','t1','person','Ann','update_stop','Bath: 3 nights',?,?,?)`,
      JSON.stringify({ v: 2, itineraries: { i1: oldSnapshot(2) }, places: {} }),
      JSON.stringify({ v: 2, itineraries: { i1: oldSnapshot(3) }, places: {} }),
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

  it("keeps the stops as they were and reads the itinerary without connections", async () => {
    const it = await services.itineraries.get("i1");
    expect(it.stops.map((s) => [s.id, s.position, s.nights])).toEqual([
      ["s-bath", 0, 3],
      ["s-york", 1, 2],
    ]);
    expect(it.connections).toEqual([]);
    expect(it.items).toEqual([
      { type: "stop", id: "s-bath", position: 0 },
      { type: "stop", id: "s-york", position: 1 },
    ]);
    expect(it.summary.legs.map((l) => [l.type, l.fromName, l.toName])).toEqual([
      ["road", "Ghent", "Bath"],
      ["road", "Bath", "York"],
      ["road", "York", "Ghent"],
    ]);
    expect(it.summary).toMatchObject({ totalNights: 5, nightsOnBoard: 0, connectionsCount: 0, totalConnectionMinutes: 0 });
    expect(await prisma!.connection.count()).toBe(0);
  });

  it("undoes a change logged with the old snapshot", async () => {
    const outcome = await services.changes.undo("t1", me);
    expect(outcome).toMatchObject({ undone: { id: "ch-nights" } });
    const it = await services.itineraries.get("i1");
    expect(it.stops.map((s) => [s.id, s.nights])).toEqual([
      ["s-bath", 2],
      ["s-york", 2],
    ]);
    expect(it.connections).toEqual([]);
  });

  it("takes a connection, and the trip can still be deleted with it", async () => {
    const { connectionId } = await services.connections.add(me, {
      itineraryId: "i1",
      from: { placeName: "Dover", lat: 51.126, lon: 1.313 },
      to: { placeName: "Dunkirk", lat: 51.029, lon: 2.185 },
      mode: "ferry",
      name: "DFDS Dover – Dunkirk",
      durationMinutes: 120,
    });
    const it = await services.itineraries.get("i1");
    expect(it.items.map((i) => i.id)).toEqual(["s-bath", "s-york", connectionId]);
    // Deleting a trip cascades to its itineraries, connections and places in
    // one statement; the connections' NO ACTION keys to places must allow it.
    await prisma!.trip.delete({ where: { id: "t1" } });
    expect(await prisma!.connection.count()).toBe(0);
    expect(await prisma!.place.count()).toBe(0);
  });
});

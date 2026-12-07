import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaStore } from "../repositories/store.js";
import { FakeGeocoder } from "../testing/fake-geocoder.js";
import { FakeLegService } from "../testing/fake-legs.js";
import { TOOLS } from "../tools/index.js";
import { runTool, type Actor } from "../tools/types.js";
import { AccountService } from "./account-service.js";
import { createServices } from "./create-services.js";
import type { Services } from "./types.js";

// An installation from before users (decision 51): a database made with the
// migrations up to places and filled the way that code wrote it. The users
// migration must apply to it and leave every trip without members; the
// first person to sign in then owns them all, and the next one sees none.

const coreDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaBin = join(coreDir, "node_modules", ".bin", "prisma");
const USERS_MIGRATION = "20261210090000_users";
const ISSUER = "https://auth.example.com";

describe("the users migration on an existing database", () => {
  const dir = mkdtempSync(join(tmpdir(), "tab-migrate-users-"));
  const url = `file:${join(dir, "test.db")}`;
  let prisma: PrismaClient | undefined;
  let services: Services;
  let accounts: AccountService;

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

  const old = (sql: string, ...values: unknown[]) => prisma!.$executeRawUnsafe(sql, ...values);
  let clock = Date.UTC(2026, 11, 1);
  const at = () => (clock += 60_000);

  beforeAll(async () => {
    deploy(USERS_MIGRATION);
    prisma = new PrismaClient({ datasources: { db: { url } } });
    for (const [id, title] of [
      ["t1", "UK"],
      ["t2", "Norway"],
    ] as const) {
      await old(
        `INSERT INTO "Trip" ("id","title","interests","constraints","createdAt","updatedAt") VALUES (?,?,'[]','[]',?,?)`,
        id, title, at(), clock,
      );
      await old(
        `INSERT INTO "Change" ("id","tripId","actorKind","actorLabel","action","summary","before","after","createdAt")
         VALUES (?,?,'person','Ann','create_trip',?,'{"v":2,"trip":null,"itineraries":{},"places":{}}','{}',?)`,
        `ch-${id}`, id, `Created the trip "${title}"`, at(),
      );
    }
    await prisma.$disconnect();

    deploy();
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const store = createPrismaStore(prisma);
    services = createServices({ store, legs: new FakeLegService(), geocoder: new FakeGeocoder() });
    accounts = new AccountService(store);
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it("leaves the trips without members and the old changes without a user", async () => {
    expect(await prisma!.tripMember.count()).toBe(0);
    expect(await prisma!.user.count()).toBe(0);
    const changes = await prisma!.change.findMany({ orderBy: { seq: "asc" } });
    expect(changes.map((c) => [c.id, c.actorLabel, c.actorUserId])).toEqual([
      ["ch-t1", "Ann", null],
      ["ch-t2", "Ann", null],
    ]);
    // Single-user mode keeps working on the migrated database as before.
    const everyone: Actor = { kind: "person", label: "Ann" };
    const listed = await runTool(TOOLS, "list_trips", {}, { services, actor: everyone });
    expect(listed.ok && (listed.result as { trips: Array<{ title: string }> }).trips.map((t) => t.title)).toEqual(["Norway", "UK"]);
  });

  it("gives every old trip to the first person who signs in, and none to the next", async () => {
    const ann = await accounts.signIn({ issuer: ISSUER, subject: "1", username: "ann", displayName: "Ann", email: null, groups: [] });
    expect(ann.adoptedTripIds.sort()).toEqual(["t1", "t2"]);
    const bob = await accounts.signIn({ issuer: ISSUER, subject: "2", username: "bob", displayName: "Bob", email: null, groups: [] });
    expect(bob.adoptedTripIds).toEqual([]);

    const annTrips = await runTool(TOOLS, "list_trips", {}, { services, actor: { kind: "person", label: "Ann", userId: ann.user.id } });
    expect(annTrips.ok && (annTrips.result as { trips: Array<{ id: string; role: string }> }).trips.map((t) => [t.id, t.role])).toEqual([
      ["t2", "owner"],
      ["t1", "owner"],
    ]);
    const bobGet = await runTool(TOOLS, "get_trip", { tripId: "t1" }, { services, actor: { kind: "person", label: "Bob", userId: bob.user.id } });
    expect(bobGet).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

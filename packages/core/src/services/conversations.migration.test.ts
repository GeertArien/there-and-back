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
import { createConversations } from "./conversation-service.js";
import { createServices } from "./create-services.js";
import { createPrismaStore } from "../repositories/store.js";
import type { Services } from "./types.js";

// An installation from before stored conversations (decision 58): its ideas
// become kind "other", nothing else about places moves, and the new tables
// start empty and work.

const coreDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaBin = join(coreDir, "node_modules", ".bin", "prisma");
const MIGRATION = "20261216090000_conversations";
const me: Actor = { kind: "person", label: "Ann" };

describe("the conversations migration on an existing database", () => {
  const dir = mkdtempSync(join(tmpdir(), "tab-migrate-conversations-"));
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
  const old = (sql: string, ...values: unknown[]) => prisma!.$executeRawUnsafe(sql, ...values);

  beforeAll(async () => {
    deploy(MIGRATION);
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await old(
      `INSERT INTO "Trip" ("id","title","originName","originLat","originLon","totalNights","interests","constraints","createdAt","updatedAt")
       VALUES ('t1','UK','Ghent',51.05,3.72,7,'[]','[]',?,?)`,
      created, created,
    );
    await old(
      `INSERT INTO "Place" ("id","tripId","name","lat","lon","description","stars","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`,
      "p-bath", "t1", "Bath", 51.38106, -2.35901, "Roman baths.", 2, created, created,
    );
    await old(
      `INSERT INTO "Idea" ("id","placeId","title","note","link","bookAhead","position","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`,
      "i-baths", "p-bath", "Roman Baths", "Go early.", "https://example.com/baths", 1, 0, created, created,
    );
    await old(
      `INSERT INTO "Idea" ("id","placeId","title","note","link","bookAhead","position","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?)`,
      "i-sally", "p-bath", "Sally Lunn's", "", null, 0, 1, created, created,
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

  it("keeps every idea, each of kind other", async () => {
    const bath = await services.places.get("p-bath");
    expect(bath.ideas.map((i) => [i.id, i.title, i.note, i.link, i.bookAhead, i.position, i.kind])).toEqual([
      ["i-baths", "Roman Baths", "Go early.", "https://example.com/baths", true, 0, "other"],
      ["i-sally", "Sally Lunn's", "", null, false, 1, "other"],
    ]);
    expect(bath).toMatchObject({ name: "Bath", stars: 2, description: "Roman baths." });
  });

  it("lets ideas take a kind afterwards", async () => {
    await services.ideas.update(me, "i-sally", { kind: "eat" });
    expect((await services.places.get("p-bath")).ideas.find((i) => i.id === "i-sally")?.kind).toBe("eat");
  });

  it("starts with no conversations, and they work", async () => {
    expect(await prisma!.conversation.count()).toBe(0);
    expect(await prisma!.conversationMessage.count()).toBe(0);
    const conversations = createConversations(createPrismaStore(prisma!), services);
    const made = await conversations.create(me, "t1", { subjectType: "place", subjectId: "p-bath" });
    expect(made).toMatchObject({ title: "New conversation", subject: { type: "place", id: "p-bath", name: "Bath", exists: true } });
    expect((await conversations.list(me, "t1")).map((c) => c.id)).toEqual([made.id]);
  });
});

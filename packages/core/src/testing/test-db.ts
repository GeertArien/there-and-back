import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const coreDir = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");

export interface TestDb {
  prisma: PrismaClient;
  /** Disconnects and deletes the database file. */
  cleanup(): Promise<void>;
}

/**
 * A fresh SQLite database in a temporary directory, migrated with the
 * project's own migrations, so tests run against the real schema. Make one
 * per test file (in beforeAll) and clean it up in afterAll.
 */
export async function createTestDb(): Promise<TestDb> {
  const dir = mkdtempSync(join(tmpdir(), "there-and-back-test-"));
  const url = `file:${join(dir, "test.db")}`;
  // Core's own prisma binary, so this works from any package's tests.
  execFileSync(join(coreDir, "node_modules", ".bin", "prisma"), ["migrate", "deploy"], {
    cwd: coreDir,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "ignore",
  });
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();
  return {
    prisma,
    async cleanup() {
      await prisma.$disconnect();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

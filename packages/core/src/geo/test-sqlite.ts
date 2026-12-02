// Test-only: a throwaway SQLite database with the real migrations applied,
// for the Prisma leg-cache repository test. Kept inside src/geo so it does not
// collide with the shared test-db helper the core-domain work adds.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const coreDir = fileURLToPath(new URL("../../", import.meta.url));

export function createTestSqlite(): { prisma: PrismaClient; cleanup: () => Promise<void> } {
  const dir = mkdtempSync(join(tmpdir(), "tab-geo-"));
  const url = `file:${join(dir, "test.db")}`;
  execFileSync(join(coreDir, "node_modules", ".bin", "prisma"), ["migrate", "deploy"], {
    cwd: coreDir,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  return {
    prisma,
    cleanup: async () => {
      await prisma.$disconnect();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

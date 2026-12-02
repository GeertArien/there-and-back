// Starts the BUILT server for the browser tests (Playwright's webServer runs
// this): a fresh SQLite file in a new temporary folder, the migrations
// applied to it, then `node apps/server/dist/index.js` in the foreground.
// Every run starts from an empty database, so tests never see each other's
// leftovers from an earlier run. The folder is removed when the server stops.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const server = join(root, "apps", "server", "dist", "index.js");
const web = join(root, "apps", "web", "dist", "index.html");
const prisma = join(root, "packages", "core", "node_modules", ".bin", "prisma");
const schema = join(root, "packages", "core", "prisma", "schema.prisma");

for (const [file, what] of [
  [server, "the server"],
  [web, "the web app"],
] as const) {
  if (!existsSync(file)) {
    console.error(`${what} is not built (${file} is missing). Run \`pnpm build\` first.`);
    process.exit(1);
  }
}

const dir = mkdtempSync(join(tmpdir(), "there-and-back-e2e-"));
const env = { ...process.env, DATABASE_URL: `file:${join(dir, "e2e.db")}` };
const cleanUp = () => rmSync(dir, { recursive: true, force: true });

const migrate = spawnSync(prisma, ["migrate", "deploy", "--schema", schema], { env, stdio: ["ignore", "ignore", "inherit"] });
if (migrate.status !== 0) {
  cleanUp();
  console.error("Applying the migrations to the test database failed.");
  process.exit(1);
}

const child = spawn(process.execPath, [server], { env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => {
  cleanUp();
  process.exit(code ?? (signal ? 1 : 0));
});

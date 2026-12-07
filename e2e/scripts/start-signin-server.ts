// Starts the BUILT server a second time, in sign-in mode (decision 51), for
// the sign-in browser test: a fresh SQLite file holding one trip from before
// users, the fake OpenID Connect provider on localhost (core's test helper,
// imported straight from source), and the server pointed at it. Nothing
// here touches the network. Everything is removed when the server stops.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeOidcProvider } from "../../packages/core/src/testing/fake-oidc-provider.ts";
import { OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_PORT, OLD_TRIP_TITLE, SIGNIN_PORT, SIGNIN_URL } from "../env.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const server = join(root, "apps", "server", "dist", "index.js");
const prisma = join(root, "packages", "core", "node_modules", ".bin", "prisma");
const schema = join(root, "packages", "core", "prisma", "schema.prisma");
if (!existsSync(server)) {
  console.error(`The server is not built (${server} is missing). Run \`pnpm build\` first.`);
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), "there-and-back-e2e-signin-"));
const databaseUrl = `file:${join(dir, "e2e.db")}`;
const env = { ...process.env, DATABASE_URL: databaseUrl };

const provider = new FakeOidcProvider({
  clientId: OIDC_CLIENT_ID,
  clientSecret: OIDC_CLIENT_SECRET,
  port: OIDC_PORT,
  users: [
    { sub: "e2e-ann", preferred_username: "ann", name: "Ann", email: "ann@example.com", groups: ["family"] },
    { sub: "e2e-bob", preferred_username: "bob", name: "Bob", groups: ["family"] },
  ],
});
const issuer = await provider.start();

const cleanUp = () => {
  void provider.close();
  rmSync(dir, { recursive: true, force: true });
};
function fail(message: string): never {
  cleanUp();
  console.error(message);
  process.exit(1);
}

if (spawnSync(prisma, ["migrate", "deploy", "--schema", schema], { env, stdio: ["ignore", "ignore", "inherit"] }).status !== 0) {
  fail("Applying the migrations to the sign-in test database failed.");
}
// A trip as single-user mode left it: no members.
const seed = spawnSync(prisma, ["db", "execute", "--url", databaseUrl, "--stdin"], {
  input: `INSERT INTO "Trip" ("id","title","interests","constraints","createdAt","updatedAt") VALUES ('old-trip','${OLD_TRIP_TITLE}','[]','[]',0,0);`,
  stdio: ["pipe", "ignore", "inherit"],
});
if (seed.status !== 0) fail("Adding the old trip to the sign-in test database failed.");

const child = spawn(process.execPath, [server], {
  env: {
    ...env,
    PORT: String(SIGNIN_PORT),
    OIDC_ISSUER_URL: issuer,
    OIDC_CLIENT_ID,
    OIDC_CLIENT_SECRET,
    APP_URL: SIGNIN_URL,
    OIDC_ALLOWED_GROUP: "family",
  },
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => {
  cleanUp();
  process.exit(code ?? (signal ? 1 : 0));
});

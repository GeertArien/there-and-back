// Starts the BUILT server for the browser tests (Playwright's webServer runs
// this): a fresh SQLite file in a new temporary folder, the migrations
// applied to it, then `node apps/server/dist/index.js` in the foreground.
// Every run starts from an empty database, so tests never see each other's
// leftovers from an earlier run. The folder is removed when the server stops.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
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
const env = {
  ...process.env,
  DATABASE_URL: `file:${join(dir, "e2e.db")}`,
  // A fresh secret per run, so Settings → AI can save keys; never written down.
  SECRETS_KEY: process.env.SECRETS_KEY || randomBytes(32).toString("base64"),
};
const fakeAi = startFakeAiEndpoint();
const cleanUp = () => {
  fakeAi.close();
  rmSync(dir, { recursive: true, force: true });
};

const migrate = spawnSync(prisma, ["migrate", "deploy", "--schema", schema], { env, stdio: ["ignore", "ignore", "inherit"] });
if (migrate.status !== 0) {
  cleanUp();
  console.error("Applying the migrations to the test database failed.");
  process.exit(1);
}

/**
 * A fake OpenAI-compatible endpoint on localhost (port and key from the
 * Playwright config), so the Settings → AI test can press Test without the
 * network: GET /v1/models and a streamed POST /v1/chat/completions, for the
 * one key only (401 otherwise).
 */
function startFakeAiEndpoint(): Server {
  const port = Number(process.env.E2E_FAKE_AI_PORT);
  const key = process.env.E2E_FAKE_AI_KEY;
  const fake = createServer((req, res) => {
    req.resume();
    if (!key || req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":{"message":"Incorrect API key provided."}}');
      return;
    }
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"object":"list","data":[{"id":"fake-model"}]}');
      return;
    }
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      res.writeHead(200, { "Content-Type": "text/event-stream" }).end(`${chunk({ content: "OK" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`);
      return;
    }
    res.writeHead(404).end();
  });
  if (port) fake.listen(port, "127.0.0.1");
  return fake;
}

const child = spawn(process.execPath, [server], { env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code, signal) => {
  cleanUp();
  process.exit(code ?? (signal ? 1 : 0));
});

import { buildApp, createAppServices } from "./app.js";
import { describeAuth, loadConfig, type ServerConfig } from "./config.js";
import { shortVersion, versionFromEnv } from "./version.js";

// The first log line names the build, so a log shows which version ran.
console.log(`There & Back ${shortVersion(versionFromEnv())}`);

let config: ServerConfig;
try {
  config = loadConfig();
} catch (err) {
  // An incomplete sign-in setup: the message names the variable to fix.
  console.error((err as Error).message);
  process.exit(1);
}
let wiring: ReturnType<typeof createAppServices>;
try {
  wiring = createAppServices();
} catch (err) {
  // A misconfigured provider (say ROUTING_PROVIDER=osrm without
  // OSRM_BASE_URL): the message names the variable to fix.
  console.error((err as Error).message);
  process.exit(1);
}
const { geo, ai, search, services, accounts } = wiring;
// The AI settings live in the database (Settings → AI). Warnings first: an
// old AI_* variable that is still set, a missing SECRETS_KEY, saved keys
// that cannot be used. Then which routing, geocoding, AI and search services
// are in use (names, hosts and models; never a key or the secret).
const aiStart = await ai.start();
for (const line of aiStart.warnings) console.warn(`warning: ${line}`);
console.log(geo.describe());
console.log(aiStart.info);
console.log(search.describe());
console.log(describeAuth(config));
const app = await buildApp({ config, services, aiSettings: ai, accounts });

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

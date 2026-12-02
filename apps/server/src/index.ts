import { buildApp, createAppServices } from "./app.js";
import { loadConfig } from "./config.js";
import { shortVersion, versionFromEnv } from "./version.js";

// The first log line names the build, so a log shows which version ran.
console.log(`There & Back ${shortVersion(versionFromEnv())}`);

const config = loadConfig();
let wiring: ReturnType<typeof createAppServices>;
try {
  wiring = createAppServices();
} catch (err) {
  // A misconfigured provider (say ROUTING_PROVIDER=osrm without
  // OSRM_BASE_URL, or AI_PROVIDER=anthropic without AI_API_KEY): the message
  // names the variable to fix.
  console.error((err as Error).message);
  process.exit(1);
}
const { geo, ai, search, services } = wiring;
// Which routing, geocoding, AI and search services are in use (hosts and
// models, never keys).
console.log(geo.describe());
console.log(ai.describe());
console.log(search.describe());
const app = await buildApp({ config, services, ai: ai.provider });

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

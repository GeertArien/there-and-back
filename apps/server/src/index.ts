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
  // OSRM_BASE_URL): the message names the variable to fix.
  console.error((err as Error).message);
  process.exit(1);
}
const { geo, services } = wiring;
// Which routing and geocoding services are in use (hosts, never keys).
console.log(geo.describe());
const app = await buildApp({ config, services });

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

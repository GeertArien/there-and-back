import { buildApp, createAppServices } from "./app.js";
import { describeAuth, describeFeatureRequests, loadConfig, type ServerConfig } from "./config.js";
import { shortVersion, versionFromEnv } from "./version.js";

// The first log line names the build, so a log shows which version ran.
console.log(`There & Back ${shortVersion(versionFromEnv())}`);

let config: ServerConfig;
try {
  config = loadConfig();
} catch (err) {
  // An incomplete sign-in setup or a malformed FEATURE_REQUESTS_REPO: the message names the variable to fix.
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
const { geo, images, ai, toolServers, services, accounts, conversations } = wiring;
// The AI settings and the tool servers live in the database (Settings → AI,
// Settings → Tool servers). Warnings first: an old AI_* variable that is
// still set, a missing SECRETS_KEY, saved keys that cannot be used. Then
// which routing, geocoding and AI services and which tool servers are in use
// (names, hosts and models; never a key or the secret).
const aiStart = await ai.start();
const toolStart = await toolServers.start();
for (const line of [...aiStart.warnings, ...toolStart.warnings]) console.warn(`warning: ${line}`);
console.log(geo.describe());
console.log(images.describe());
console.log(aiStart.info);
console.log(toolStart.info);
console.log(describeAuth(config));
console.log(describeFeatureRequests(config));
const app = await buildApp({ config, services, aiSettings: ai, toolServers, accounts, conversations });

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

// Regions and pictures of places that are still missing (places from before
// they existed, lookups that failed last time) are looked up in the
// background, one polite request at a time; the server is already serving.
void services.background.start().catch((err: unknown) => {
  console.warn(`warning: places: the background lookups did not start: ${(err as Error).message}`);
});

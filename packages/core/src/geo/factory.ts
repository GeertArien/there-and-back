import { DEFAULT_FIXTURE_PATH, FixtureGeocoder, FixtureRouting, loadGeoFixture, type GeoFixture } from "./fixture.js";
import { DEFAULT_TIMEOUT_MS, normaliseBaseUrl, type FetchLike, type HttpOptions } from "./http.js";
import type { LegCacheRepository } from "./leg-cache.js";
import { PrismaLegCacheRepository, type LegCachePrismaClient } from "./leg-cache.prisma.js";
import { CachedLegService, DEFAULT_LEG_CONCURRENCY, UnconfiguredLegService } from "./leg-service.js";
import { DEFAULT_NOMINATIM_USER_AGENT, NominatimGeocoder } from "./nominatim.js";
import { DEFAULT_ORS_BASE_URL, OpenRouteServiceGeocoder, OpenRouteServiceRouting } from "./openrouteservice.js";
import { OsrmRouting } from "./osrm.js";
import type { Geocoder, LegService, RoutingProvider } from "./types.js";

// Builds the geo services from env (decision 5). Misconfiguration fails at
// start-up with a message naming the variable to fix; a missing provider is
// not an error, it only makes legs report GeoUnavailableError when asked.

export interface GeoDeps {
  prisma: LegCachePrismaClient;
  /** Defaults to the global fetch. Tests pass a fake. */
  fetch?: FetchLike;
  /** Overrides the Prisma-backed leg cache (tests). */
  legCache?: LegCacheRepository;
}

export interface Geo {
  legs: LegService;
  geocoder: Geocoder | null;
  routing: RoutingProvider | null;
  /** One line for the start-up log: provider names and hosts, never keys. */
  describe(): string;
}

const ROUTING_PROVIDERS = ["openrouteservice", "osrm", "fixture", "none"] as const;
const GEOCODING_PROVIDERS = ["openrouteservice", "nominatim", "fixture", "none"] as const;
const DEFAULT_NOMINATIM_BASE_URL = "https://nominatim.openstreetmap.org";

const NO_ROUTING_MESSAGE =
  "No routing provider is configured, so drive and cycle times cannot be computed. " +
  "Set ORS_API_KEY (openrouteservice), or ROUTING_PROVIDER=osrm with OSRM_BASE_URL.";

/** Empty strings count as unset, as `.env` files often leave them. */
function read(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

function pick<T extends string>(env: NodeJS.ProcessEnv, name: string, allowed: readonly T[], fallback: T): T {
  const v = read(env, name)?.toLowerCase();
  if (v === undefined) return fallback;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new Error(`${name}="${env[name]}" is not a known provider; use one of: ${allowed.join(", ")}.`);
  }
  return v as T;
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const v = read(env, name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number of at least 1, got "${v}".`);
  return n;
}

function host(url: string): string {
  return new URL(url).host;
}

export function createGeo(env: NodeJS.ProcessEnv, deps: GeoDeps): Geo {
  const orsKey = read(env, "ORS_API_KEY");
  const fallback = orsKey ? "openrouteservice" : "none";
  const routingName = pick(env, "ROUTING_PROVIDER", ROUTING_PROVIDERS, fallback);
  const geocodingName = pick(env, "GEOCODING_PROVIDER", GEOCODING_PROVIDERS, fallback);

  const http: HttpOptions = {
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    timeoutMs: positiveInt(env, "GEO_TIMEOUT_MS", DEFAULT_TIMEOUT_MS),
  };
  const concurrency = positiveInt(env, "GEO_CONCURRENCY", DEFAULT_LEG_CONCURRENCY);

  const requireOrsKey = (forWhat: string): string => {
    if (!orsKey) throw new Error(`${forWhat}=openrouteservice needs ORS_API_KEY.`);
    return orsKey;
  };
  const orsBaseUrl = normaliseBaseUrl(read(env, "ORS_BASE_URL") ?? DEFAULT_ORS_BASE_URL, "ORS_BASE_URL");

  // Read once, shared by both fixture providers.
  let fixture: GeoFixture | undefined;
  const fixturePath = read(env, "GEO_FIXTURE_PATH") ?? DEFAULT_FIXTURE_PATH;
  const getFixture = () => (fixture ??= loadGeoFixture(fixturePath));

  let routing: RoutingProvider | null = null;
  let routingWhere = "";
  switch (routingName) {
    case "openrouteservice":
      routing = new OpenRouteServiceRouting({ ...http, apiKey: requireOrsKey("ROUTING_PROVIDER"), baseUrl: orsBaseUrl });
      routingWhere = host(orsBaseUrl);
      break;
    case "osrm": {
      const raw = read(env, "OSRM_BASE_URL");
      if (!raw) throw new Error("ROUTING_PROVIDER=osrm needs OSRM_BASE_URL (for example https://router.project-osrm.org).");
      const baseUrl = normaliseBaseUrl(raw, "OSRM_BASE_URL");
      routing = new OsrmRouting({ ...http, baseUrl });
      routingWhere = host(baseUrl);
      break;
    }
    case "fixture":
      routing = new FixtureRouting(getFixture());
      routingWhere = fixturePath;
      break;
    case "none":
      break;
  }

  let geocoder: Geocoder | null = null;
  let geocodingWhere = "";
  switch (geocodingName) {
    case "openrouteservice":
      geocoder = new OpenRouteServiceGeocoder({ ...http, apiKey: requireOrsKey("GEOCODING_PROVIDER"), baseUrl: orsBaseUrl });
      geocodingWhere = host(orsBaseUrl);
      break;
    case "nominatim": {
      const baseUrl = normaliseBaseUrl(read(env, "NOMINATIM_BASE_URL") ?? DEFAULT_NOMINATIM_BASE_URL, "NOMINATIM_BASE_URL");
      geocoder = new NominatimGeocoder({
        ...http,
        baseUrl,
        userAgent: read(env, "NOMINATIM_USER_AGENT") ?? DEFAULT_NOMINATIM_USER_AGENT,
      });
      geocodingWhere = host(baseUrl);
      break;
    }
    case "fixture":
      geocoder = new FixtureGeocoder(getFixture());
      geocodingWhere = fixturePath;
      break;
    case "none":
      break;
  }

  const legs: LegService = routing
    ? new CachedLegService(routing, deps.legCache ?? new PrismaLegCacheRepository(deps.prisma), { concurrency })
    : new UnconfiguredLegService(NO_ROUTING_MESSAGE);

  const line =
    `geo: routing=${routing ? `${routing.id} (${routingWhere})` : "none (set ORS_API_KEY or ROUTING_PROVIDER)"}, ` +
    `geocoding=${geocoder ? `${geocoder.id} (${geocodingWhere})` : "none (set ORS_API_KEY or GEOCODING_PROVIDER)"}`;

  return { legs, geocoder, routing, describe: () => line };
}

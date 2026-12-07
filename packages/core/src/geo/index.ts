// The geo services. Most callers only need createGeo; the providers and the
// cache are exported for tests and for wiring things by hand.
export { createGeo, type Geo, type GeoDeps } from "./factory.js";
export { CachedLegService, UnconfiguredLegService, type CachedLegServiceOptions } from "./leg-service.js";
export {
  InMemoryLegCacheRepository,
  LEG_DETAIL,
  type CachedLeg,
  type LegCacheRepository,
  type LegKey,
} from "./leg-cache.js";
export { PrismaLegCacheRepository, type LegCachePrismaClient } from "./leg-cache.prisma.js";
export { OpenRouteServiceGeocoder, OpenRouteServiceRouting, type OrsOptions } from "./openrouteservice.js";
export { OsrmRouting, type OsrmOptions } from "./osrm.js";
export { NominatimGeocoder, type NominatimOptions } from "./nominatim.js";
export {
  DEFAULT_FIXTURE_PATH,
  FixtureGeocoder,
  FixtureRouting,
  estimateRoute,
  loadGeoFixture,
  type GeoFixture,
} from "./fixture.js";
export type { FetchLike, HttpOptions } from "./http.js";
export { decodePolyline, encodePolyline } from "./polyline.js";

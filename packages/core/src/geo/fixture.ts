import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { greatCircleMeters, roundPoint } from "./math.js";
import { encodePolyline } from "./polyline.js";
import type {
  Geocoder,
  LatLon,
  Place,
  RouteProfile,
  RouteResult,
  RoutingProvider,
} from "./types.js";

// Recorded answers for tests, CI and end-to-end runs, so none of them needs
// the network or an API key. The shipped fixture (fixtures/uk.json) holds
// real Nominatim and OSRM answers written by scripts/record-geo-fixtures.ts.

/**
 * Where the shipped fixture lives: next to this source file, or, in the
 * server and MCP bundles, next to the bundle (their builds copy it there).
 */
export const DEFAULT_FIXTURE_PATH = fileURLToPath(new URL("./fixtures/uk.json", import.meta.url));

const latLon = z.object({ lat: z.number(), lon: z.number() });
const place = z.object({
  name: z.string(),
  label: z.string(),
  lat: z.number(),
  lon: z.number(),
  country: z.string().optional(),
  region: z.string().optional(),
  countryName: z.string().optional(),
});
const crossing = z.object({
  kind: z.enum(["ferry", "train"]),
  distanceMeters: z.number(),
  durationSeconds: z.number(),
  name: z.string().optional(),
});
const routeResult = z.object({
  distanceMeters: z.number(),
  durationSeconds: z.number(),
  geometry: z.string().nullable(),
  // A fixture recorded before crossings existed has none: unknown.
  crossings: z.array(crossing).nullable().default(null),
});
export const geoFixtureSchema = z.object({
  description: z.string().optional(),
  places: z.array(z.object({ query: z.string(), country: z.string().optional(), results: z.array(place) })),
  routes: z.array(
    z.object({
      profile: z.enum(["driving", "cycling"]),
      from: latLon,
      to: latLon,
      /** null = recorded "no route". */
      result: routeResult.nullable(),
    }),
  ),
});
export type GeoFixture = z.infer<typeof geoFixtureSchema>;

export function loadGeoFixture(path: string = DEFAULT_FIXTURE_PATH): GeoFixture {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(
      `Cannot read the geo fixture at ${path} (${(err as Error).message}). Set GEO_FIXTURE_PATH to a fixture file.`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(`The geo fixture at ${path} is not JSON: ${(err as Error).message}`);
  }
  const parsed = geoFixtureSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`The geo fixture at ${path} is not valid: ${parsed.error.issues[0]?.message ?? "unknown problem"}`);
  }
  return parsed.data;
}

const normalise = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export class FixtureGeocoder implements Geocoder {
  readonly id = "fixture";
  constructor(private readonly fixture: GeoFixture) {}

  async search(query: string, options: { limit?: number; country?: string } = {}): Promise<Place[]> {
    const q = normalise(query);
    if (!q) return [];
    const country = options.country?.trim().toUpperCase();
    // The recorded query first; otherwise any recorded place with that name,
    // so "Durham" finds what was recorded as "Durham, County Durham".
    const recorded = this.fixture.places.find((p) => normalise(p.query) === q);
    const candidates = recorded
      ? recorded.results
      : this.fixture.places.flatMap((p) => p.results).filter((r) => normalise(r.name) === q);
    const matching = country ? candidates.filter((r) => !r.country || r.country === country) : candidates;
    return matching.slice(0, options.limit ?? 5).map((r) => ({ ...r }));
  }

  /**
   * The nearest recorded place within REVERSE_RADIUS_M, standing in for a
   * real reverse lookup: what a test needs from it is the region and the
   * country, which a nearby recorded town shares. Nothing nearby: null, as
   * a real service answers for the open sea.
   */
  async reverse(lat: number, lon: number): Promise<Place | null> {
    const nearest = this.fixture.places
      .flatMap((p) => p.results)
      .map((r) => ({ r, m: greatCircleMeters(r, { lat, lon }) }))
      .filter((x) => x.m <= REVERSE_RADIUS_M)
      .sort((a, b) => a.m - b.m)[0];
    return nearest ? { ...nearest.r } : null;
  }
}

/** How far the fixture's reverse lookup looks for a recorded place. */
const REVERSE_RADIUS_M = 30_000;

/** Speeds for estimated legs: a road-trip average, and a touring cyclist. */
const ESTIMATE_SPEED_KMH: Record<RouteProfile, number> = { driving: 75, cycling: 18 };
/** Roads are not straight: the estimate adds 30 % to the great-circle distance. */
const ESTIMATE_DETOUR = 1.3;

const routeKey = (profile: RouteProfile, from: LatLon, to: LatLon) => {
  const a = roundPoint(from);
  const b = roundPoint(to);
  return `${profile}|${a.lat},${a.lon}|${b.lat},${b.lon}`;
};

export class FixtureRouting implements RoutingProvider {
  readonly id = "fixture";
  private readonly routes = new Map<string, RouteResult | null>();

  constructor(fixture: GeoFixture) {
    for (const r of fixture.routes) this.routes.set(routeKey(r.profile, r.from, r.to), r.result);
  }

  async route(from: LatLon, to: LatLon, profile: RouteProfile): Promise<RouteResult | null> {
    const key = routeKey(profile, from, to);
    if (this.routes.has(key)) {
      const recorded = this.routes.get(key);
      return recorded ? { ...recorded, crossings: recorded.crossings?.map((c) => ({ ...c })) ?? null } : null;
    }
    return estimateRoute(from, to, profile);
  }
}

/**
 * A deterministic stand-in for pairs that were never recorded, so a test
 * that drags a stop somewhere new still gets plausible figures. A straight
 * line may well cross the sea, so whether the leg has crossings is unknown
 * (null), never "all driving".
 */
export function estimateRoute(from: LatLon, to: LatLon, profile: RouteProfile): RouteResult {
  const a = roundPoint(from);
  const b = roundPoint(to);
  const distanceMeters = Math.round(greatCircleMeters(a, b) * ESTIMATE_DETOUR);
  const durationSeconds = Math.round(distanceMeters / ((ESTIMATE_SPEED_KMH[profile] * 1000) / 3600));
  return { distanceMeters, durationSeconds, geometry: encodePolyline([a, b]), crossings: null };
}

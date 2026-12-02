import { z } from "zod";
import { detail, geoRequest, parseJson, RateLimiter, type HttpOptions } from "./http.js";
import { round5 } from "./math.js";
import {
  GeoUnavailableError,
  type Geocoder,
  type LatLon,
  type Place,
  type RouteProfile,
  type RouteResult,
  type RoutingProvider,
} from "./types.js";

// The hosted openrouteservice API (decision 5): directions and Pelias
// geocoding, one API key. The key goes in the Authorization header, never in
// a URL, so it cannot end up in a log line or an error message.
//
// The free plan allows about 40 directions and 100 geocoding requests a
// minute. Requests are spaced to stay under that, and a 429 is still retried
// (see http.ts) in case the quota is shared with another client.
//
// The response formats follow the published API documentation
// (https://openrouteservice.org/dev/#/api-docs); they have not yet been
// checked against the live service from this code. The opt-in test in
// openrouteservice.live.test.ts does that once a key is available.

export const DEFAULT_ORS_BASE_URL = "https://api.openrouteservice.org";

export interface OrsOptions extends HttpOptions {
  apiKey: string;
  baseUrl?: string;
  /** Proactive spacing. Default 40 (routing) / 100 (geocoding), the free plan. */
  requestsPerMinute?: number;
}

const ORS_PROFILES: Record<RouteProfile, string> = {
  driving: "driving-car",
  cycling: "cycling-regular",
};

// ORS error codes meaning "no route", not "the service failed":
// 2009 route not found, 2010 no routable point near a coordinate.
const NO_ROUTE_CODES = new Set([2009, 2010]);

const AUTH_HINT = "Check ORS_API_KEY (and that the key's daily quota is not used up).";

const directionsAnswer = z.object({
  routes: z.array(
    z.object({
      // ORS leaves distance and duration out when they are zero.
      summary: z.object({ distance: z.number().optional(), duration: z.number().optional() }),
      geometry: z.string().optional(),
    }),
  ),
});
const errorAnswer = z.object({
  error: z.union([
    z.object({ code: z.number(), message: z.string().optional() }),
    z.string(),
  ]),
});

function makeLimiter(options: OrsOptions, fallbackPerMinute: number): RateLimiter {
  const perMinute = options.requestsPerMinute ?? fallbackPerMinute;
  return new RateLimiter(perMinute > 0 ? Math.ceil(60_000 / perMinute) : 0, options);
}

export class OpenRouteServiceRouting implements RoutingProvider {
  readonly id = "openrouteservice";
  private readonly baseUrl: string;
  private readonly limiter: RateLimiter;

  constructor(private readonly options: OrsOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_ORS_BASE_URL).replace(/\/+$/, "");
    this.limiter = makeLimiter(options, 40);
  }

  async route(from: LatLon, to: LatLon, profile: RouteProfile): Promise<RouteResult | null> {
    const res = await geoRequest(
      {
        url: `${this.baseUrl}/v2/directions/${ORS_PROFILES[profile]}`,
        init: {
          method: "POST",
          headers: {
            Authorization: this.options.apiKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            coordinates: [
              [from.lon, from.lat],
              [to.lon, to.lat],
            ],
            instructions: false,
          }),
        },
        service: "openrouteservice",
        authHint: AUTH_HINT,
        limiter: this.limiter,
      },
      this.options,
    );
    return parseOrsDirections(res.status, res.text);
  }
}

/** Exported for tests: turns one /v2/directions JSON answer into a RouteResult. */
export function parseOrsDirections(status: number, text: string): RouteResult | null {
  const body = parseJson(text, "openrouteservice");
  if (status === 200) {
    const ok = directionsAnswer.safeParse(body);
    if (!ok.success) {
      throw new GeoUnavailableError(`openrouteservice sent an unexpected directions answer${detail(text)}`);
    }
    const route = ok.data.routes[0];
    if (!route) return null;
    return {
      distanceMeters: route.summary.distance ?? 0,
      durationSeconds: route.summary.duration ?? 0,
      geometry: route.geometry ?? null,
    };
  }
  const err = errorAnswer.safeParse(body);
  if (err.success && typeof err.data.error === "object" && NO_ROUTE_CODES.has(err.data.error.code)) {
    return null;
  }
  const why = err.success
    ? typeof err.data.error === "string"
      ? err.data.error
      : `error ${err.data.error.code}${err.data.error.message ? `: ${err.data.error.message}` : ""}`
    : "";
  throw new GeoUnavailableError(
    `openrouteservice could not compute the route (HTTP ${status})${why ? `: ${why}` : detail(text)}`,
  );
}

const geocodeAnswer = z.object({
  features: z.array(z.unknown()),
});
const feature = z.object({
  geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]).rest(z.number()) }),
  properties: z
    .object({
      name: z.string().optional(),
      label: z.string().optional(),
      country_code: z.string().optional(),
    })
    .passthrough(),
});

export class OpenRouteServiceGeocoder implements Geocoder {
  readonly id = "openrouteservice";
  private readonly baseUrl: string;
  private readonly limiter: RateLimiter;

  constructor(private readonly options: OrsOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_ORS_BASE_URL).replace(/\/+$/, "");
    this.limiter = makeLimiter(options, 100);
  }

  async search(query: string, options: { limit?: number; country?: string } = {}): Promise<Place[]> {
    const text = query.trim();
    if (!text) return [];
    const limit = options.limit === undefined ? 5 : Math.min(40, Math.max(1, Math.floor(options.limit)));
    const params = new URLSearchParams({ text, size: String(limit) });
    // Pelias takes ISO 3166 alpha-2 or alpha-3 here.
    if (options.country) params.set("boundary.country", options.country.trim().toUpperCase());
    const res = await geoRequest(
      {
        url: `${this.baseUrl}/geocode/search?${params}`,
        init: { headers: { Authorization: this.options.apiKey, Accept: "application/json" } },
        service: "openrouteservice",
        authHint: AUTH_HINT,
        limiter: this.limiter,
      },
      this.options,
    );
    if (res.status !== 200) {
      throw new GeoUnavailableError(`openrouteservice geocoding answered HTTP ${res.status}${detail(res.text)}`);
    }
    return parseOrsGeocode(res.text);
  }
}

/** Exported for tests: turns a Pelias GeoJSON answer into places. */
export function parseOrsGeocode(text: string): Place[] {
  const parsed = geocodeAnswer.safeParse(parseJson(text, "openrouteservice"));
  if (!parsed.success) {
    throw new GeoUnavailableError(`openrouteservice sent an unexpected geocoding answer${detail(text)}`);
  }
  const places: Place[] = [];
  for (const raw of parsed.data.features) {
    const f = feature.safeParse(raw);
    if (!f.success) continue;
    const [lon, lat] = f.data.geometry.coordinates;
    const props = f.data.properties;
    const label = props.label ?? props.name;
    if (!label) continue;
    const country = props.country_code?.toUpperCase();
    places.push({
      name: props.name ?? label.split(",")[0]!.trim(),
      label,
      lat: round5(lat),
      lon: round5(lon),
      ...(country ? { country } : {}),
    });
  }
  return places;
}

import { z } from "zod";
import { cleanName, crossingKind } from "./crossings.js";
import { detail, geoRequest, parseJson, RateLimiter, type HttpOptions } from "./http.js";
import { greatCircleMeters, round5 } from "./math.js";
import { decodePolyline } from "./polyline.js";
import {
  type Crossing,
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
//
// Crossings: the request asks for the `waytype` extra (way type 9 is a
// ferry; a car shuttle train is routed as a ferry too) and for the steps. See
// orsCrossings for how their figures are worked out.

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

const extraInfo = z.object({
  /** [first point index, last point index, value] over the route geometry. */
  values: z.array(z.tuple([z.number(), z.number(), z.number()])),
  summary: z
    .array(z.object({ value: z.number(), distance: z.number().optional(), amount: z.number().optional() }))
    .optional(),
});
const orsStep = z.object({
  distance: z.number().optional(),
  duration: z.number().optional(),
  name: z.string().optional(),
  /** [first, last] point index of the step in the route geometry. */
  way_points: z.tuple([z.number(), z.number()]),
});
const orsRoute = z.object({
  // ORS leaves distance and duration out when they are zero.
  summary: z.object({ distance: z.number().optional(), duration: z.number().optional() }),
  geometry: z.string().optional(),
  segments: z.array(z.object({ steps: z.array(orsStep).optional() })).optional(),
  // The documentation calls the extra "waytype" in the request and
  // "waytypes" in the answer; either key is read.
  extras: z.object({ waytypes: extraInfo.optional(), waytype: extraInfo.optional() }).optional(),
});
const directionsAnswer = z.object({ routes: z.array(orsRoute) });

/** openrouteservice's way type for a ferry (a shuttle train is one too). */
const WAYTYPE_FERRY = 9;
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
            // The steps give the crossings their durations and names.
            instructions: true,
            extra_info: ["waytype"],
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
      crossings: orsCrossings(route),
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

/**
 * The ferry parts of an openrouteservice route, from the waytype extra.
 *
 * The extra marks point ranges of the geometry, and its summary gives the
 * exact total distance per way type, but nothing per range and no durations.
 * So:
 * - distance: each range's length along the geometry, scaled so the ranges add
 *   up to the summary's ferry distance (exact when there is one crossing);
 * - duration: ESTIMATED from the steps that overlap the range, each step's
 *   duration counted in proportion to the part of its length on the ferry. A
 *   ferry is normally a step of its own, which makes this close to exact;
 * - name: that of the step with the largest share of the range.
 * Without the extra, or without the geometry to place it, they are unknown.
 */
function orsCrossings(route: z.infer<typeof orsRoute>): Crossing[] | null {
  const waytypes = route.extras?.waytypes ?? route.extras?.waytype;
  if (!waytypes) return null;
  const ranges: Array<[number, number]> = [];
  for (const [from, to, value] of waytypes.values) {
    if (value !== WAYTYPE_FERRY || to <= from) continue;
    const last = ranges.at(-1);
    if (last && last[1] === from) last[1] = to;
    else ranges.push([from, to]);
  }
  if (ranges.length === 0) return [];
  if (!route.geometry) return null;

  let points: LatLon[];
  try {
    points = decodePolyline(route.geometry);
  } catch {
    return null;
  }
  // Metres along the geometry up to each point.
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1]! + greatCircleMeters(points[i - 1]!, points[i]!));
  const at = (i: number) => along[Math.max(0, Math.min(i, along.length - 1))]!;
  const shared = (a: [number, number], b: [number, number]) =>
    Math.max(0, Math.min(at(a[1]), at(b[1])) - Math.max(at(a[0]), at(b[0])));

  const lengths = ranges.map(([a, b]) => at(b) - at(a));
  const measured = lengths.reduce((sum, l) => sum + l, 0);
  const stated = waytypes.summary?.find((s) => s.value === WAYTYPE_FERRY)?.distance;
  const scale = stated !== undefined && measured > 0 ? stated / measured : 1;
  const steps = (route.segments ?? []).flatMap((s) => s.steps ?? []);

  return ranges.map((range, i) => {
    let durationSeconds = 0;
    let best: { share: number; name: string | undefined } = { share: 0, name: undefined };
    for (const step of steps) {
      const stepLength = at(step.way_points[1]) - at(step.way_points[0]);
      const share = shared(range, step.way_points);
      if (stepLength <= 0 || share <= 0) continue;
      durationSeconds += (step.duration ?? 0) * (share / stepLength);
      if (share > best.share) best = { share, name: cleanName(step.name) };
    }
    return {
      kind: crossingKind(best.name),
      distanceMeters: Math.round(lengths[i]! * scale * 10) / 10,
      durationSeconds: Math.round(durationSeconds * 10) / 10,
      ...(best.name !== undefined ? { name: best.name } : {}),
    };
  });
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
      country: z.string().optional(),
      // Who's On First's hierarchy, which Pelias uses: in the UK the
      // macroregion is England or Scotland and the region a county; in
      // France the macroregion is the région and the region a département.
      macroregion: z.string().optional(),
      region: z.string().optional(),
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

  async reverse(lat: number, lon: number): Promise<Place | null> {
    const params = new URLSearchParams({
      "point.lat": String(lat),
      "point.lon": String(lon),
      size: "1",
      // Town level and up, not the nearest address.
      layers: "locality,localadmin,county,macrocounty,region,macroregion",
    });
    const res = await geoRequest(
      {
        url: `${this.baseUrl}/geocode/reverse?${params}`,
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
    return parseOrsGeocode(res.text)[0] ?? null;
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
    const region = (props.macroregion ?? props.region)?.trim();
    const countryName = props.country?.trim();
    places.push({
      name: props.name ?? label.split(",")[0]!.trim(),
      label,
      lat: round5(lat),
      lon: round5(lon),
      ...(country ? { country } : {}),
      ...(region ? { region } : {}),
      ...(countryName ? { countryName } : {}),
    });
  }
  return places;
}

import { z } from "zod";
import { detail, geoRequest, parseJson, type HttpOptions } from "./http.js";
import {
  GeoUnavailableError,
  type LatLon,
  type RouteProfile,
  type RouteResult,
  type RoutingProvider,
} from "./types.js";

// Routing against any OSRM server (decision 5: the self-hosted future).
//
// An OSRM server serves whatever profile its data was built with and ignores
// the profile name in the URL: the public demo server answers a "cycling"
// request with a car route. So which profiles a server really has is
// configuration, and asking for any other one fails loudly instead of
// returning car times for a bike trip.

export interface OsrmOptions extends HttpOptions {
  baseUrl: string;
  /** Profiles this server really serves. Default: see defaultOsrmProfiles. */
  profiles?: RouteProfile[];
}

const DEMO_HOSTS = new Set(["router.project-osrm.org"]);

/** The demo server is car only; a self-hosted one is trusted to have both. */
export function defaultOsrmProfiles(baseUrl: string): RouteProfile[] {
  try {
    if (DEMO_HOSTS.has(new URL(baseUrl).host)) return ["driving"];
  } catch {
    // An invalid URL fails later, with a clearer message.
  }
  return ["driving", "cycling"];
}

const okAnswer = z.object({
  code: z.literal("Ok"),
  routes: z.array(
    z.object({
      distance: z.number(),
      duration: z.number(),
      geometry: z.string().optional(),
    }),
  ),
});
const codeAnswer = z.object({ code: z.string(), message: z.string().optional() });

/** OSRM codes meaning "the server worked, there just is no route". */
const NO_ROUTE_CODES = new Set(["NoRoute", "NoSegment"]);

export class OsrmRouting implements RoutingProvider {
  readonly id = "osrm";
  private readonly baseUrl: string;
  private readonly profiles: RouteProfile[];

  constructor(private readonly options: OsrmOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.profiles = options.profiles ?? defaultOsrmProfiles(this.baseUrl);
  }

  async route(from: LatLon, to: LatLon, profile: RouteProfile): Promise<RouteResult | null> {
    if (!this.profiles.includes(profile)) {
      throw new GeoUnavailableError(
        `The OSRM server at ${new URL(this.baseUrl).host} has no ${profile} profile ` +
          `(it serves: ${this.profiles.join(", ")}). Point OSRM_BASE_URL at a server built ` +
          `with a ${profile} profile, or use openrouteservice.`,
      );
    }
    const coords = `${from.lon},${from.lat};${to.lon},${to.lat}`;
    const url = `${this.baseUrl}/route/v1/${profile}/${coords}?overview=simplified&geometries=polyline`;
    const answer = await geoRequest({ url, service: "OSRM" }, this.options);
    return parseOsrmRoute(answer.status, answer.text);
  }
}

/** Exported for tests: turns one OSRM /route answer into a RouteResult. */
export function parseOsrmRoute(status: number, text: string): RouteResult | null {
  const body = parseJson(text, "OSRM");
  const ok = okAnswer.safeParse(body);
  if (ok.success) {
    const route = ok.data.routes[0];
    if (!route) return null;
    return {
      distanceMeters: route.distance,
      durationSeconds: route.duration,
      geometry: route.geometry ?? null,
    };
  }
  const coded = codeAnswer.safeParse(body);
  if (coded.success && NO_ROUTE_CODES.has(coded.data.code)) return null;
  const why = coded.success ? `${coded.data.code}${coded.data.message ? ` (${coded.data.message})` : ""}` : "";
  throw new GeoUnavailableError(
    `OSRM gave an unexpected answer (HTTP ${status})${why ? `: ${why}` : detail(text)}`,
  );
}

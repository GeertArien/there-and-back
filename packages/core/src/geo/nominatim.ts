import { z } from "zod";
import { detail, geoRequest, parseJson, RateLimiter, type HttpOptions } from "./http.js";
import { round5 } from "./math.js";
import { GeoUnavailableError, type Geocoder, type Place } from "./types.js";

// Geocoding against a Nominatim server. The public instance's usage policy
// (https://operations.osmfoundation.org/policies/nominatim/) asks for at most
// one request per second and a User-Agent that identifies the application;
// both are enforced here, whichever server is configured.

export interface NominatimOptions extends HttpOptions {
  baseUrl: string;
  /** Identifies the app to the server operator. No personal data. */
  userAgent: string;
  /** Language for labels. Default "en", so Welsh and Gaelic places read consistently. */
  language?: string;
  /** Minimum gap between requests. Default 1000 ms, as the policy asks. */
  minIntervalMs?: number;
}

export const DEFAULT_NOMINATIM_USER_AGENT = "there-and-back (self-hosted holiday planner)";

const item = z.object({
  lat: z.string(),
  lon: z.string(),
  name: z.string().optional(),
  display_name: z.string(),
  address: z.object({ country_code: z.string().optional() }).passthrough().optional(),
});
const answer = z.array(z.unknown());

export class NominatimGeocoder implements Geocoder {
  readonly id = "nominatim";
  private readonly baseUrl: string;
  private readonly limiter: RateLimiter;

  constructor(private readonly options: NominatimOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.limiter = new RateLimiter(options.minIntervalMs ?? 1000, options);
  }

  async search(query: string, options: { limit?: number; country?: string } = {}): Promise<Place[]> {
    const text = query.trim();
    if (!text) return [];
    const params = new URLSearchParams({
      q: text,
      format: "jsonv2",
      limit: String(clampLimit(options.limit)),
      addressdetails: "1",
      "accept-language": this.options.language ?? "en",
    });
    if (options.country) params.set("countrycodes", options.country.trim().toLowerCase());
    const res = await geoRequest(
      {
        url: `${this.baseUrl}/search?${params}`,
        init: { headers: { "User-Agent": this.options.userAgent, Accept: "application/json" } },
        service: "Nominatim",
        authHint: "Nominatim blocks clients that break its usage policy; check NOMINATIM_USER_AGENT.",
        limiter: this.limiter,
      },
      this.options,
    );
    if (res.status !== 200) {
      throw new GeoUnavailableError(`Nominatim answered HTTP ${res.status}${detail(res.text)}`);
    }
    return parseNominatimSearch(res.text);
  }
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 5;
  return Math.min(20, Math.max(1, Math.floor(limit)));
}

/** Exported for tests: turns a Nominatim jsonv2 /search answer into places. */
export function parseNominatimSearch(text: string): Place[] {
  const parsed = answer.safeParse(parseJson(text, "Nominatim"));
  if (!parsed.success) {
    throw new GeoUnavailableError(`Nominatim sent an unexpected answer${detail(text)}`);
  }
  const places: Place[] = [];
  for (const raw of parsed.data) {
    const one = item.safeParse(raw);
    if (!one.success) continue;
    const lat = Number(one.data.lat);
    const lon = Number(one.data.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const country = one.data.address?.country_code?.toUpperCase();
    places.push({
      name: one.data.name || one.data.display_name.split(",")[0]!.trim(),
      label: one.data.display_name,
      lat: round5(lat),
      lon: round5(lon),
      ...(country ? { country } : {}),
    });
  }
  return places;
}

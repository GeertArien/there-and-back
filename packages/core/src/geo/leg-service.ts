import { LEG_DETAIL, legKeyString, type LegCacheRepository, type LegKey } from "./leg-cache.js";
import { round5 } from "./math.js";
import {
  GeoUnavailableError,
  type LatLon,
  type LegService,
  type RouteProfile,
  type RouteResult,
  type RoutingProvider,
} from "./types.js";

// Legs come from the cache first and from the routing provider only for
// misses; distances and durations are never stored on stops (CLAUDE.md:
// derived, never stored).
//
// Choices worth knowing:
// - Coordinates are rounded to 5 decimals before the lookup AND before asking
//   the provider, so the cached figure is exactly the one for the key.
// - A cached row counts only if the current provider computed it. Switching
//   providers (or leaving fixture estimates behind after a test run against a
//   real database) then refreshes legs as they are read, instead of mixing
//   two services' figures in one itinerary.
// - The same goes for a row written before legs carried what they carry now
//   (its `detail` is below LEG_DETAIL; rows from before crossings are 0): it
//   is fetched again when read, so an existing installation gains crossings
//   without anyone clearing the cache. The provider's answer may still be
//   "crossings unknown" (null); that is stored as it is and not asked again.
// - "No route" is not written to the database: the table only holds figures,
//   and a made-up figure (0 km) would be read as a real leg. It is remembered
//   in memory for a short while (default 10 minutes), so re-reading an
//   itinerary with an impossible leg does not ask the provider every time,
//   while a fixed stop or an improved map is picked up soon after.
// - Provider calls go through one queue per service (default 2 at a time,
//   first come first served), shared by concurrent callers, so loading six
//   itineraries at once stays inside a provider's rate limit. The same pair
//   asked for twice, in one call or by two calls at once, is fetched once.
// - Each leg is saved as soon as it arrives. If the provider then fails, the
//   call throws GeoUnavailableError (whatever the provider threw is wrapped in
//   one) and legs not yet started are skipped, but
//   what was fetched is kept: the next read continues where this one stopped,
//   which is how a first load survives a throttled free plan.
// - A leg from a point to the same point is 0 km / 0 min, all driving,
//   without a request.

export interface CachedLegServiceOptions {
  /** Provider calls in flight at once. Default 2. */
  concurrency?: number;
  /** How long an answered "no route" is remembered. Default 10 minutes. */
  noRouteTtlMs?: number;
  now?: () => number;
}

export const DEFAULT_LEG_CONCURRENCY = 2;
const DEFAULT_NO_ROUTE_TTL_MS = 10 * 60 * 1000;

/** First come, first served: callers start in the order they asked. */
class Queue {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      // Hand the slot straight to the next waiter, so the count stays right.
      if (next) next();
      else this.active--;
    }
  }
}

interface Abort {
  error?: unknown;
}

export class CachedLegService implements LegService {
  private readonly queue: Queue;
  private readonly noRouteUntil = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<RouteResult | null>>();
  private readonly noRouteTtlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly provider: RoutingProvider,
    private readonly cache: LegCacheRepository,
    options: CachedLegServiceOptions = {},
  ) {
    const concurrency = options.concurrency ?? DEFAULT_LEG_CONCURRENCY;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error(`Leg concurrency must be a whole number of at least 1, got ${concurrency}.`);
    }
    this.queue = new Queue(concurrency);
    this.noRouteTtlMs = options.noRouteTtlMs ?? DEFAULT_NO_ROUTE_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  async legs(points: LatLon[], profile: RouteProfile): Promise<(RouteResult | null)[]> {
    if (points.length < 2) return [];
    const keys: LegKey[] = [];
    for (let i = 1; i < points.length; i++) {
      const from = points[i - 1]!;
      const to = points[i]!;
      keys.push({
        profile,
        fromLat: round5(from.lat),
        fromLon: round5(from.lon),
        toLat: round5(to.lat),
        toLon: round5(to.lon),
      });
    }

    const results = new Map<string, RouteResult | null>();
    const toLookUp = new Map<string, LegKey>();
    for (const k of keys) {
      const s = legKeyString(k);
      if (results.has(s) || toLookUp.has(s)) continue;
      if (k.fromLat === k.toLat && k.fromLon === k.toLon) {
        results.set(s, { distanceMeters: 0, durationSeconds: 0, geometry: null, crossings: [] });
      } else if ((this.noRouteUntil.get(s) ?? 0) > this.now()) {
        results.set(s, null);
      } else {
        toLookUp.set(s, k);
      }
    }

    if (toLookUp.size > 0) {
      const rows = await this.cache.findMany([...toLookUp.values()]);
      for (const row of rows) {
        if (row.provider !== this.provider.id || row.detail < LEG_DETAIL) continue;
        const s = legKeyString(row);
        if (!toLookUp.has(s)) continue;
        results.set(s, {
          distanceMeters: row.distanceMeters,
          durationSeconds: row.durationSeconds,
          geometry: row.geometry,
          crossings: row.crossings,
        });
        toLookUp.delete(s);
      }
    }

    if (toLookUp.size > 0) {
      const abort: Abort = {};
      const misses = [...toLookUp.entries()];
      const settled = await Promise.allSettled(
        misses.map(([s, k]) =>
          this.fetchLeg(s, k, abort).then(
            (r) => results.set(s, r),
            (err: unknown) => {
              abort.error ??= err;
              throw err;
            },
          ),
        ),
      );
      if (settled.some((r) => r.status === "rejected")) throw abort.error;
    }

    return keys.map((k) => results.get(legKeyString(k)) ?? null);
  }

  private fetchLeg(s: string, k: LegKey, abort: Abort): Promise<RouteResult | null> {
    const existing = this.inFlight.get(s);
    if (existing) return existing;
    const p = this.queue
      .run(async () => {
        // An earlier leg of this call failed: do not spend requests (or
        // rate-limit waits) on the rest.
        if (abort.error) throw abort.error;
        try {
          let result: RouteResult | null;
          try {
            result = await this.provider.route(
              { lat: k.fromLat, lon: k.fromLon },
              { lat: k.toLat, lon: k.toLon },
              k.profile,
            );
          } catch (err) {
            throw toGeoError(err, this.provider.id);
          }
          if (result) {
            this.noRouteUntil.delete(s);
            await this.cache.save({ ...k, ...result, provider: this.provider.id, detail: LEG_DETAIL });
          } else {
            this.noRouteUntil.set(s, this.now() + this.noRouteTtlMs);
          }
          return result;
        } catch (err) {
          // Recorded before the queue slot is handed on, so the next leg
          // of this call already sees it.
          abort.error ??= err;
          throw err;
        }
      })
      .finally(() => this.inFlight.delete(s));
    this.inFlight.set(s, p);
    return p;
  }
}

function toGeoError(err: unknown, providerId: string): GeoUnavailableError {
  if (err instanceof GeoUnavailableError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new GeoUnavailableError(`Routing with ${providerId} failed: ${message}`, { cause: err });
}

/** Used when no routing provider is configured: every request says how to fix it. */
export class UnconfiguredLegService implements LegService {
  constructor(private readonly message: string) {}

  async legs(points: LatLon[]): Promise<(RouteResult | null)[]> {
    if (points.length < 2) return [];
    throw new GeoUnavailableError(this.message);
  }
}

import type { RouteProfile, RouteResult } from "./types.js";

// Where computed legs are kept. Keyed by profile plus the coordinate pair,
// rounded to 5 decimals; direction matters (A→B and B→A are separate rows,
// since one-way streets and ferries make them differ).

export interface LegKey {
  profile: RouteProfile;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
}

/**
 * How much a cached row knows. Rows written before crossings existed are
 * detail 0: they lack crossings, so the leg service fetches them again.
 * Raise this when a later change adds more to what a leg carries.
 */
export const LEG_DETAIL = 1;

export interface CachedLeg extends LegKey, RouteResult {
  /** Which provider computed it (RoutingProvider.id). */
  provider: string;
  /** LEG_DETAIL when the row was written; older rows are stale. */
  detail: number;
  fetchedAt: Date;
}

export interface LegCacheRepository {
  /** The rows that exist for these keys, in any order. */
  findMany(keys: LegKey[]): Promise<CachedLeg[]>;
  /** Insert, or replace the row with the same key. */
  save(leg: Omit<CachedLeg, "fetchedAt">): Promise<void>;
}

export function legKeyString(k: LegKey): string {
  return `${k.profile}|${k.fromLat},${k.fromLon}|${k.toLat},${k.toLon}`;
}

/** For tests, and for running without a database. */
export class InMemoryLegCacheRepository implements LegCacheRepository {
  readonly rows = new Map<string, CachedLeg>();
  constructor(private readonly now: () => Date = () => new Date()) {}

  async findMany(keys: LegKey[]): Promise<CachedLeg[]> {
    const out: CachedLeg[] = [];
    for (const k of keys) {
      const row = this.rows.get(legKeyString(k));
      if (row) out.push({ ...row });
    }
    return out;
  }

  async save(leg: Omit<CachedLeg, "fetchedAt">): Promise<void> {
    this.rows.set(legKeyString(leg), { ...leg, fetchedAt: this.now() });
  }
}

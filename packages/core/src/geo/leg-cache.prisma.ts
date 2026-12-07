import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { CachedLeg, LegCacheRepository, LegKey } from "./leg-cache.js";
import type { Crossing, RouteProfile } from "./types.js";

// The only geo module that touches Prisma (CLAUDE.md: repositories are the
// only code that imports it). Works on SQLite now and Postgres later: the
// queries are plain equality on the unique key.

/** All this repository needs from the client, so callers can pass a narrower one. */
export type LegCachePrismaClient = Pick<PrismaClient, "legCache">;

// SQLite allows 999 bound variables per statement; a key uses five.
const CHUNK = 150;

const storedCrossings = z.array(
  z.object({
    kind: z.enum(["ferry", "train"]),
    distanceMeters: z.number(),
    durationSeconds: z.number(),
    name: z.string().optional(),
  }),
);

export class PrismaLegCacheRepository implements LegCacheRepository {
  constructor(private readonly prisma: LegCachePrismaClient) {}

  async findMany(keys: LegKey[]): Promise<CachedLeg[]> {
    const out: CachedLeg[] = [];
    for (let i = 0; i < keys.length; i += CHUNK) {
      const chunk = keys.slice(i, i + CHUNK);
      const rows = await this.prisma.legCache.findMany({
        where: {
          OR: chunk.map((k) => ({
            profile: k.profile,
            fromLat: k.fromLat,
            fromLon: k.fromLon,
            toLat: k.toLat,
            toLon: k.toLon,
          })),
        },
      });
      for (const r of rows) {
        if (r.profile !== "driving" && r.profile !== "cycling") continue;
        let crossings: Crossing[] | null = null;
        let detail = r.detail;
        if (r.crossings !== null) {
          const parsed = storedCrossings.safeParse(r.crossings);
          // A row whose crossings cannot be read is as good as an old one.
          if (parsed.success) crossings = parsed.data;
          else detail = 0;
        }
        out.push({
          profile: r.profile as RouteProfile,
          fromLat: r.fromLat,
          fromLon: r.fromLon,
          toLat: r.toLat,
          toLon: r.toLon,
          distanceMeters: r.distanceMeters,
          durationSeconds: r.durationSeconds,
          geometry: r.geometry,
          crossings,
          provider: r.provider,
          detail,
          fetchedAt: r.fetchedAt,
        });
      }
    }
    return out;
  }

  async save(leg: Omit<CachedLeg, "fetchedAt">): Promise<void> {
    const data = {
      distanceMeters: leg.distanceMeters,
      durationSeconds: leg.durationSeconds,
      geometry: leg.geometry,
      // DbNull: a SQL NULL ("unknown"), not the JSON value null.
      crossings: leg.crossings === null ? Prisma.DbNull : (leg.crossings as unknown as Prisma.InputJsonValue),
      detail: leg.detail,
      provider: leg.provider,
      fetchedAt: new Date(),
    };
    const key = {
      profile: leg.profile,
      fromLat: leg.fromLat,
      fromLon: leg.fromLon,
      toLat: leg.toLat,
      toLon: leg.toLon,
    };
    const where = { profile_fromLat_fromLon_toLat_toLon: key };
    try {
      await this.prisma.legCache.upsert({ where, create: { ...key, ...data }, update: data });
    } catch (err) {
      // Another process (the stdio MCP program) may insert the same leg
      // between upsert's read and its insert; then the row exists, so update it.
      if ((err as { code?: string }).code !== "P2002") throw err;
      await this.prisma.legCache.update({ where, data });
    }
  }
}

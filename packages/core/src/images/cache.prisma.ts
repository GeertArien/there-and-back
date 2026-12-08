import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { CachedImages, ImageCacheKey, ImageCacheRepository } from "./cache.js";

// The only images module that touches Prisma (CLAUDE.md: repositories are
// the only code that imports it).

export type ImageCachePrismaClient = Pick<PrismaClient, "placeImageCache">;

// SQLite allows 999 bound variables per statement; a key uses four.
const CHUNK = 200;

const storedImages = z.array(
  z.object({
    url: z.string(),
    thumbUrl: z.string(),
    width: z.number(),
    height: z.number(),
    title: z.string(),
    credit: z.string(),
    license: z.string(),
    licenseUrl: z.string().nullable(),
    sourcePageUrl: z.string(),
  }),
);

export class PrismaImageCacheRepository implements ImageCacheRepository {
  constructor(private readonly prisma: ImageCachePrismaClient) {}

  async findMany(keys: ImageCacheKey[]): Promise<CachedImages[]> {
    const out: CachedImages[] = [];
    for (let i = 0; i < keys.length; i += CHUNK) {
      const chunk = keys.slice(i, i + CHUNK);
      if (chunk.length === 0) continue;
      const rows = await this.prisma.placeImageCache.findMany({
        where: { OR: chunk.map((k) => ({ provider: k.provider, nameKey: k.nameKey, lat: k.lat, lon: k.lon })) },
      });
      for (const r of rows) {
        const images = storedImages.safeParse(r.images);
        // A row that cannot be read counts as missing, so it is fetched again.
        if (!images.success) continue;
        out.push({
          provider: r.provider,
          nameKey: r.nameKey,
          lat: r.lat,
          lon: r.lon,
          version: r.version,
          images: images.data,
          fetchedAt: r.fetchedAt,
        });
      }
    }
    return out;
  }

  async put(entry: CachedImages): Promise<void> {
    const key = { provider: entry.provider, nameKey: entry.nameKey, lat: entry.lat, lon: entry.lon };
    const data = { version: entry.version, images: entry.images as object[], fetchedAt: entry.fetchedAt };
    await this.prisma.placeImageCache.upsert({
      where: { provider_nameKey_lat_lon: key },
      create: { ...key, ...data },
      update: data,
    });
  }

  async delete(key: ImageCacheKey): Promise<void> {
    await this.prisma.placeImageCache.deleteMany({
      where: { provider: key.provider, nameKey: key.nameKey, lat: key.lat, lon: key.lon },
    });
  }
}

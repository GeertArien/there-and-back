import type { PlaceImage } from "./types.js";

// The picture cache's contract (decision 56), like the leg cache's: keyed by
// provider, place name and rounded coordinates, so the same place in two
// trips is looked up once, and a renamed or moved place is looked up again.

export interface ImageCacheKey {
  provider: string;
  /** The place name, lower case with single spaces. */
  nameKey: string;
  /** Rounded to 3 decimals (about 100 m): a nudge on the map is the same place. */
  lat: number;
  lon: number;
}

export interface CachedImages extends ImageCacheKey {
  /** The provider's `version` when this was fetched. */
  version: number;
  /** Best first; [] = the provider found nothing. */
  images: PlaceImage[];
  fetchedAt: Date;
}

export interface ImageCacheRepository {
  findMany(keys: ImageCacheKey[]): Promise<CachedImages[]>;
  /** Replaces any entry with the same key. */
  put(entry: CachedImages): Promise<void>;
  delete(key: ImageCacheKey): Promise<void>;
}

const round3 = (n: number) => Math.round(n * 1e3) / 1e3 + 0;

export function imageCacheKey(provider: string, name: string, lat: number, lon: number): ImageCacheKey {
  return { provider, nameKey: name.trim().toLowerCase().replace(/\s+/g, " "), lat: round3(lat), lon: round3(lon) };
}

/** One string per key, for maps and sets. */
export function keyString(k: ImageCacheKey): string {
  return `${k.provider}|${k.nameKey}|${k.lat},${k.lon}`;
}

/** For tests and for running without a database. */
export class InMemoryImageCacheRepository implements ImageCacheRepository {
  readonly entries = new Map<string, CachedImages>();

  async findMany(keys: ImageCacheKey[]): Promise<CachedImages[]> {
    return keys.flatMap((k) => {
      const e = this.entries.get(keyString(k));
      return e ? [structuredClone(e)] : [];
    });
  }

  async put(entry: CachedImages): Promise<void> {
    this.entries.set(keyString(entry), structuredClone(entry));
  }

  async delete(key: ImageCacheKey): Promise<void> {
    this.entries.delete(keyString(key));
  }
}

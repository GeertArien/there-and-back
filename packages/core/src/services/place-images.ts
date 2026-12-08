// Pictures of places as the tools show them (decision 56). The pictures are
// derived: the provider's answers, cached by place name and coordinates.
// What is stored on a place is only a person's choice among them: which
// ones are hidden and which is the cover. A read never waits on the
// network; it shows what the cache has and says `imagesPending` while a
// lookup is to come, and the lookup runs on the background queue.
import { imageCacheKey, keyString, type CachedImages, type ImageCacheKey, type ImageCacheRepository } from "../images/cache.js";
import { ImagesUnavailableError, type PlaceImage, type PlaceImageProvider } from "../images/types.js";
import { RetryLater, type BackgroundQueue } from "./background.js";
import type { TripEvents } from "./events.js";

/** A picture as lists show it: enough to show it and credit it. */
export interface ImageRef {
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
  credit: string;
  license: string;
  sourcePageUrl: string;
}

/** A picture with the place it shows, for itineraries and trips. */
export interface PlaceImageRef extends ImageRef {
  placeId: string;
  placeName: string;
}

/** What the pictures of a place depend on. */
export interface ImagePlace {
  id: string;
  tripId: string;
  name: string;
  lat: number;
  lon: number;
  /** The country's name; "" when unknown. */
  country: string;
  coverImageUrl: string | null;
  hiddenImageUrls: string[];
}

export interface PlaceImageSet {
  /** The pictures shown: the cover first, without the hidden ones. */
  images: PlaceImage[];
  /** The pictures a person hid, in the provider's order. */
  hidden: PlaceImage[];
  /** A lookup is to come: none was made yet, or the cached one is old. */
  pending: boolean;
}

export function imageRef(i: PlaceImage): ImageRef {
  return {
    url: i.url,
    thumbUrl: i.thumbUrl,
    width: i.width,
    height: i.height,
    credit: i.credit,
    license: i.license,
    sourcePageUrl: i.sourcePageUrl,
  };
}

/** The pictures of a place as shown: hidden ones out, the chosen cover (if still offered) first. */
export function arrange(offered: PlaceImage[], place: Pick<ImagePlace, "coverImageUrl" | "hiddenImageUrls">): Omit<PlaceImageSet, "pending"> {
  const hiddenSet = new Set(place.hiddenImageUrls);
  const visible = offered.filter((i) => !hiddenSet.has(i.url));
  const cover = visible.findIndex((i) => i.url === place.coverImageUrl);
  if (cover > 0) visible.unshift(...visible.splice(cover, 1));
  return { images: visible, hidden: offered.filter((i) => hiddenSet.has(i.url)) };
}

/** How many pictures a compact itinerary and a trip's cover carry. */
export const COMPACT_IMAGES = 3;
export const TRIP_COVER_IMAGES = 4;

/**
 * Pictures along a route: each stop's cover in route order, a place that
 * comes back only once, places without a picture left out.
 */
export function routeImages(
  stops: Array<{ placeId: string; placeName: string }>,
  covers: Map<string, ImageRef | null>,
  max = Infinity,
): PlaceImageRef[] {
  const out: PlaceImageRef[] = [];
  const seen = new Set<string>();
  for (const s of stops) {
    if (out.length >= max) break;
    if (seen.has(s.placeId)) continue;
    seen.add(s.placeId);
    const cover = covers.get(s.placeId);
    if (cover) out.push({ ...cover, placeId: s.placeId, placeName: s.placeName });
  }
  return out;
}

/**
 * A trip's cover pictures: the chosen itinerary's places in route order,
 * then the places with most stars, then the rest (places come sorted by
 * stars, then name), each place once.
 */
export function tripCover(
  chosenStops: Array<{ placeId: string; placeName: string }>,
  places: Array<{ id: string; name: string; stars: number; image: ImageRef | null }>,
  max = TRIP_COVER_IMAGES,
): PlaceImageRef[] {
  const covers = new Map(places.map((p) => [p.id, p.image]));
  const order = [
    ...chosenStops,
    ...places.filter((p) => p.stars > 0).map((p) => ({ placeId: p.id, placeName: p.name })),
    ...places.map((p) => ({ placeId: p.id, placeName: p.name })),
  ];
  return routeImages(order, covers, max);
}

export interface PlaceImageOptions {
  /** How long a found set of pictures is kept. Default 90 days. */
  ttlMs?: number;
  /** How long "nothing found" is kept, shorter so new pictures show up. Default 7 days. */
  emptyTtlMs?: number;
  now?: () => number;
  /** Told about a failed lookup; the server logs it. */
  log?: (line: string) => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class PlaceImageService {
  /**
   * Lookups that failed (the provider busy or down): not pending, and asked
   * again only once their pause is over (from 10 minutes up to 6 hours), by
   * the next read or the background's periodic scan, or at a refresh.
   */
  private readonly retry: RetryLater;
  /** Which trips wait for a lookup, to tell them when it lands. */
  private readonly waitingTrips = new Map<string, Set<string>>();
  private readonly ttlMs: number;
  private readonly emptyTtlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly provider: PlaceImageProvider | null,
    private readonly cache: ImageCacheRepository,
    private readonly queue: BackgroundQueue,
    private readonly events: TripEvents,
    private readonly options: PlaceImageOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? 90 * DAY_MS;
    this.emptyTtlMs = options.emptyTtlMs ?? 7 * DAY_MS;
    this.now = options.now ?? Date.now;
    this.retry = new RetryLater(this.now);
  }

  /** The provider in use ("wikimedia", "fixture"), or null when pictures are off. */
  get providerId(): string | null {
    return this.provider?.id ?? null;
  }

  private keyOf(p: Pick<ImagePlace, "name" | "lat" | "lon">): ImageCacheKey | null {
    return this.provider ? imageCacheKey(this.provider.id, p.name, p.lat, p.lon) : null;
  }

  private fresh(entry: CachedImages): boolean {
    if (!this.provider || entry.version !== this.provider.version) return false;
    const ttl = entry.images.length > 0 ? this.ttlMs : this.emptyTtlMs;
    return this.now() - entry.fetchedAt.getTime() < ttl;
  }

  /**
   * The pictures of these places from the cache, by place id, in one read.
   * Places whose pictures are missing or old get a lookup queued (when the
   * queue runs), so reading is also what fills the cache.
   */
  async forPlaces(places: ImagePlace[]): Promise<Map<string, PlaceImageSet>> {
    const out = new Map<string, PlaceImageSet>();
    if (!this.provider || places.length === 0) {
      for (const p of places) out.set(p.id, { images: [], hidden: [], pending: false });
      return out;
    }
    const keys = new Map<string, ImageCacheKey>();
    for (const p of places) {
      const key = this.keyOf(p)!;
      keys.set(keyString(key), key);
    }
    const entries = new Map((await this.cache.findMany([...keys.values()])).map((e) => [keyString(e), e]));
    for (const p of places) {
      const k = keyString(this.keyOf(p)!);
      const entry = entries.get(k);
      const usable = entry && entry.version === this.provider.version ? entry.images : [];
      const stale = !entry || !this.fresh(entry);
      const pending = stale && !this.retry.waiting(k);
      if (pending) this.schedule(p);
      out.set(p.id, { ...arrange(usable, p), pending });
    }
    return out;
  }

  /** Each place's cover as a list shows it, by place id; null when it has none (yet). */
  async covers(places: ImagePlace[]): Promise<Map<string, ImageRef | null>> {
    const sets = await this.forPlaces(places);
    return new Map(places.map((p) => [p.id, sets.get(p.id)?.images[0] ? imageRef(sets.get(p.id)!.images[0]!) : null]));
  }

  /** What the provider offered for this place (the cache only; [] when nothing is cached). */
  async offered(place: Pick<ImagePlace, "name" | "lat" | "lon">): Promise<PlaceImage[]> {
    const key = this.keyOf(place);
    if (!key) return [];
    const [entry] = await this.cache.findMany([key]);
    return entry && entry.version === this.provider!.version ? entry.images : [];
  }

  /** Queues a lookup for the place unless one is waiting or its pictures are fresh. */
  schedule(place: ImagePlace): void {
    const key = this.keyOf(place);
    if (!key) return;
    const k = keyString(key);
    if (this.retry.waiting(k)) return;
    const query = { name: place.name, lat: place.lat, lon: place.lon, ...(place.country ? { country: place.country } : {}) };
    const queued = this.queue.add(`images|${k}`, async () => {
      // Another read may have queued it while an earlier lookup was landing.
      const [entry] = await this.cache.findMany([key]);
      if (!entry || !this.fresh(entry)) await this.lookUp(key, k, query);
      this.landed(k);
    });
    if (!queued) return;
    const trips = this.waitingTrips.get(k) ?? new Set<string>();
    trips.add(place.tripId);
    this.waitingTrips.set(k, trips);
  }

  /** Forgets the place's cached pictures and looks them up again (refresh_place_images). */
  async refresh(place: ImagePlace): Promise<void> {
    const key = this.keyOf(place);
    if (!key) return;
    await this.cache.delete(key);
    this.retry.forget(keyString(key));
    this.schedule(place);
  }

  private async lookUp(key: ImageCacheKey, k: string, query: { name: string; lat: number; lon: number; country?: string }) {
    const provider = this.provider!;
    try {
      const images = await provider.find(query);
      await this.cache.put({ ...key, version: provider.version, images, fetchedAt: new Date(this.now()) });
      this.retry.forget(k);
    } catch (err) {
      if (!(err instanceof ImagesUnavailableError)) throw err;
      // Not cached: a failure is not "no pictures". Tried again later.
      const wait = this.retry.failed(k);
      this.options.log?.(
        `images: no pictures for "${query.name}" for now (trying again in ${Math.round(wait / 60_000)} min): ${err.message}`,
      );
    }
  }

  /** Tells the trips that waited that their places' pictures changed. */
  private landed(k: string): void {
    const trips = this.waitingTrips.get(k);
    this.waitingTrips.delete(k);
    for (const tripId of trips ?? []) this.events.emitRefresh({ tripId, reason: "place-details" });
  }
}

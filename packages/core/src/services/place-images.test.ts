import { describe, expect, it } from "vitest";
import { InMemoryImageCacheRepository, imageCacheKey, keyString } from "../images/cache.js";
import { ImagesUnavailableError, type PlaceImage, type PlaceImageProvider, type PlaceImageQuery } from "../images/types.js";
import { BackgroundQueue } from "./background.js";
import { TripEvents, type TripRefresh } from "./events.js";
import { PlaceImageService, arrange, routeImages, tripCover, type ImagePlace } from "./place-images.js";

const DAY = 24 * 60 * 60 * 1000;

const picture = (n: number): PlaceImage => ({
  url: `https://upload.example/${n}.jpg`,
  thumbUrl: `https://upload.example/${n}-thumb.jpg`,
  width: 1280,
  height: 960,
  title: `Picture ${n}`,
  credit: "Someone",
  license: "CC BY 4.0",
  licenseUrl: null,
  sourcePageUrl: `https://commons.example/${n}`,
});

/** A provider whose answers the test sets per name. */
class Scripted implements PlaceImageProvider {
  readonly id = "scripted";
  version = 1;
  readonly queries: PlaceImageQuery[] = [];
  answers = new Map<string, PlaceImage[] | Error>();
  async find(q: PlaceImageQuery): Promise<PlaceImage[]> {
    this.queries.push(q);
    const a = this.answers.get(q.name) ?? [];
    if (a instanceof Error) throw a;
    return a;
  }
}

const place = (name: string, extra: Partial<ImagePlace> = {}): ImagePlace => ({
  id: `p-${name}`,
  tripId: "t1",
  name,
  lat: 51.38,
  lon: -2.36,
  country: "United Kingdom",
  coverImageUrl: null,
  hiddenImageUrls: [],
  ...extra,
});

function setup() {
  let now = Date.UTC(2026, 11, 1);
  const provider = new Scripted();
  const cache = new InMemoryImageCacheRepository();
  const queue = new BackgroundQueue();
  const events = new TripEvents();
  const refreshes: TripRefresh[] = [];
  events.subscribeRefresh((e) => refreshes.push(e));
  const logged: string[] = [];
  const service = new PlaceImageService(provider, cache, queue, events, {
    ttlMs: 30 * DAY,
    emptyTtlMs: 2 * DAY,
    now: () => now,
    log: (l) => logged.push(l),
  });
  return { provider, cache, queue, service, refreshes, logged, advance: (ms: number) => (now += ms) };
}

describe("PlaceImageService", () => {
  it("miss → pending and one lookup (with the country); hit → no lookup; the trip is told when it lands", async () => {
    const { provider, queue, service, refreshes } = setup();
    provider.answers.set("Bath", [picture(1), picture(2)]);
    // Not started: nothing is looked up, the read still answers.
    expect((await service.forPlaces([place("Bath")])).get("p-Bath")).toEqual({ images: [], hidden: [], pending: true });
    expect(provider.queries).toHaveLength(0);

    queue.start();
    const first = await service.forPlaces([place("Bath"), place("Bath", { id: "p-Bath-2", tripId: "t2" })]);
    expect(first.get("p-Bath")!.pending).toBe(true);
    await queue.idle();
    expect(provider.queries).toEqual([{ name: "Bath", lat: 51.38, lon: -2.36, country: "United Kingdom" }]);
    expect(refreshes).toEqual([
      { tripId: "t1", reason: "place-details" },
      { tripId: "t2", reason: "place-details" },
    ]);

    const second = await service.forPlaces([place("Bath")]);
    expect(second.get("p-Bath")).toEqual({ images: [picture(1), picture(2)], hidden: [], pending: false });
    await queue.idle();
    expect(provider.queries).toHaveLength(1);
  });

  it("nothing found is kept for the shorter time, pictures for the longer one; a new provider version looks again", async () => {
    const { provider, cache, queue, service, advance } = setup();
    queue.start();
    provider.answers.set("Bath", [picture(1)]);
    await service.forPlaces([place("Bath"), place("Nowhere")]);
    await queue.idle();
    expect(provider.queries.map((q) => q.name)).toEqual(["Bath", "Nowhere"]);

    advance(3 * DAY);
    const later = await service.forPlaces([place("Bath"), place("Nowhere")]);
    expect(later.get("p-Bath")!.pending).toBe(false);
    expect(later.get("p-Nowhere")!.pending).toBe(true);
    await queue.idle();
    expect(provider.queries.map((q) => q.name)).toEqual(["Bath", "Nowhere", "Nowhere"]);

    advance(31 * DAY);
    const stale = await service.forPlaces([place("Bath")]);
    // Old pictures are still shown while the new lookup runs.
    expect(stale.get("p-Bath")).toMatchObject({ images: [picture(1)], pending: true });
    await queue.idle();

    provider.version = 2;
    const versioned = await service.forPlaces([place("Bath")]);
    // Another version's answer is not used at all.
    expect(versioned.get("p-Bath")).toMatchObject({ images: [], pending: true });
    await queue.idle();
    const [entry] = await cache.findMany([imageCacheKey("scripted", "Bath", 51.38, -2.36)]);
    expect(entry!.version).toBe(2);
  });

  it("a failed lookup is not cached as 'none', logged, and tried again later (10 min, then 20); refresh tries at once", async () => {
    const { provider, cache, queue, service, logged, advance } = setup();
    queue.start();
    provider.answers.set("Bath", new ImagesUnavailableError("Wikimedia answered HTTP 503"));
    await service.forPlaces([place("Bath")]);
    await queue.idle();
    expect(cache.entries.size).toBe(0);
    expect(logged).toEqual(['images: no pictures for "Bath" for now (trying again in 10 min): Wikimedia answered HTTP 503']);
    // Until the pause is over: not pending, not asked.
    expect((await service.forPlaces([place("Bath")])).get("p-Bath")!.pending).toBe(false);
    await queue.idle();
    expect(provider.queries).toHaveLength(1);

    advance(10 * 60 * 1000);
    expect((await service.forPlaces([place("Bath")])).get("p-Bath")!.pending).toBe(true);
    await queue.idle();
    expect(provider.queries).toHaveLength(2);
    expect(logged[1]).toMatch(/trying again in 20 min/);

    provider.answers.set("Bath", [picture(3)]);
    await service.refresh(place("Bath"));
    await queue.idle();
    expect((await service.forPlaces([place("Bath")])).get("p-Bath")!.images).toEqual([picture(3)]);
    expect([...cache.entries.keys()]).toEqual([keyString(imageCacheKey("scripted", "bath", 51.38, -2.36))]);
  });

  it("a waiting lookup is queued once", async () => {
    const { provider, queue, service } = setup();
    queue.start();
    await Promise.all([service.forPlaces([place("Bath")]), service.forPlaces([place("Bath")]), service.forPlaces([place("Bath")])]);
    await queue.idle();
    expect(provider.queries).toHaveLength(1);
  });

  it("offered: what the cache holds for the place", async () => {
    const { provider, queue, service } = setup();
    expect(await service.offered(place("Bath"))).toEqual([]);
    queue.start();
    provider.answers.set("Bath", [picture(1)]);
    await service.forPlaces([place("Bath")]);
    await queue.idle();
    expect(await service.offered({ name: "bath", lat: 51.3801, lon: -2.3601 })).toEqual([picture(1)]);
  });
});

describe("arranging pictures", () => {
  const all = [picture(1), picture(2), picture(3)];

  it("puts the cover first and leaves the hidden ones out; a cover no longer offered is ignored", () => {
    expect(arrange(all, { coverImageUrl: picture(3).url, hiddenImageUrls: [picture(1).url] })).toEqual({
      images: [picture(3), picture(2)],
      hidden: [picture(1)],
    });
    expect(arrange(all, { coverImageUrl: "https://gone.example/x.jpg", hiddenImageUrls: [] }).images).toEqual(all);
  });

  it("routeImages: route order, each place once, none for places without one, at most max", () => {
    const covers = new Map([
      ["a", { ...picture(1) }],
      ["b", null],
      ["c", { ...picture(3) }],
    ]);
    const stops = [
      { placeId: "a", placeName: "A" },
      { placeId: "b", placeName: "B" },
      { placeId: "a", placeName: "A" },
      { placeId: "c", placeName: "C" },
    ];
    expect(routeImages(stops, covers).map((i) => i.placeName)).toEqual(["A", "C"]);
    expect(routeImages(stops, covers, 1).map((i) => i.placeName)).toEqual(["A"]);
  });

  it("tripCover: the chosen route, then places with stars, then the rest", () => {
    const img = (n: number) => ({ ...picture(n) });
    const places = [
      { id: "s", name: "Starred", stars: 2, image: img(1) },
      { id: "x", name: "Other", stars: 0, image: img(2) },
      { id: "r", name: "On route", stars: 0, image: img(3) },
    ];
    expect(tripCover([], places).map((i) => i.placeName)).toEqual(["Starred", "Other", "On route"]);
    expect(tripCover([{ placeId: "r", placeName: "On route" }], places).map((i) => i.placeName)).toEqual(["On route", "Starred", "Other"]);
  });
});

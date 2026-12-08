import { describe, expect, it } from "vitest";
import { fakeFetch } from "../geo/test-helpers.js";
import { BackgroundQueue, RetryLater } from "../services/background.js";
import { InMemoryImageCacheRepository, imageCacheKey, keyString } from "./cache.js";
import { createImages, imagesUserAgent } from "./factory.js";
import { FixtureImages } from "./fixture.js";
import { WikimediaImages } from "./wikimedia.js";

describe("createImages", () => {
  it("follows the geocoder without IMAGES_PROVIDER, so tests and CI never go online", () => {
    expect(createImages({}, { geocoderId: "nominatim" }).provider).toBeInstanceOf(WikimediaImages);
    expect(createImages({}, { geocoderId: "openrouteservice" }).provider).toBeInstanceOf(WikimediaImages);
    expect(createImages({}, { geocoderId: "fixture" }).provider).toBeInstanceOf(FixtureImages);
    expect(createImages({}, { geocoderId: null }).provider).toBeNull();
    expect(createImages({}, { geocoderId: "nominatim" }).describe()).toBe(
      "images: wikimedia (en.wikipedia.org, commons.wikimedia.org) (default, following the geocoder)",
    );
  });

  it("IMAGES_PROVIDER wins; a wrong value or timeout names the variable", () => {
    expect(createImages({ IMAGES_PROVIDER: "none" }, { geocoderId: "nominatim" }).provider).toBeNull();
    expect(createImages({ IMAGES_PROVIDER: "none" }, { geocoderId: "nominatim" }).describe()).toBe("images: none (IMAGES_PROVIDER=none)");
    expect(createImages({ IMAGES_PROVIDER: "Fixture" }, { geocoderId: null }).describe()).toBe("images: fixture");
    expect(createImages({ IMAGES_PROVIDER: "wikimedia" }, { geocoderId: null }).provider?.id).toBe("wikimedia");
    expect(() => createImages({ IMAGES_PROVIDER: "flickr" }, { geocoderId: null })).toThrow(/IMAGES_PROVIDER="flickr"/);
    expect(() => createImages({ IMAGES_PROVIDER: "wikimedia", IMAGES_TIMEOUT_MS: "soon" }, { geocoderId: null })).toThrow(/IMAGES_TIMEOUT_MS/);
  });

  it("sends a generic User-Agent with the app's version and repository, nothing personal", async () => {
    expect(imagesUserAgent("v1.2.0")).toBe("there-and-back/v1.2.0 (self-hosted holiday planner; https://github.com/GeertArien/there-and-back)");
    const fetch = fakeFetch([{ status: 200, body: { batchcomplete: true } }]);
    const { provider } = createImages({ IMAGES_PROVIDER: "wikimedia" }, { geocoderId: null, appVersion: "abc123", fetch });
    await provider!.find({ name: "Bath", lat: 51.38, lon: -2.36 });
    expect(new Headers(fetch.calls[0]!.init?.headers).get("user-agent")).toBe(imagesUserAgent("abc123"));
  });
});

describe("FixtureImages", () => {
  it("answers known places near their coordinates, with data URLs and credits; never the network", async () => {
    const images = new FixtureImages();
    const bath = await images.find({ name: "bath", lat: 51.38, lon: -2.36 });
    expect(bath.map((i) => i.title)).toEqual(["Roman Baths", "Bath Abbey", "Royal Crescent", "Pulteney Bridge"]);
    expect(bath[0]).toMatchObject({ width: 1280, height: 853, credit: "Fixture photographer 1", license: "CC BY-SA 4.0" });
    expect(bath.every((i) => i.url.startsWith("data:image/svg+xml,") && i.thumbUrl.startsWith("data:image/svg+xml,"))).toBe(true);
    // Bath, Maine is not Bath.
    expect(await images.find({ name: "Bath", lat: 43.91, lon: -69.82 })).toEqual([]);
    expect(await images.find({ name: "Atlantis", lat: 0, lon: 0 })).toEqual([]);
    expect(images.queries).toHaveLength(3);
  });
});

describe("the picture cache key", () => {
  it("is the provider, the name in lower case and the coordinates to about 100 m", async () => {
    expect(imageCacheKey("wikimedia", "  St  Ives ", 50.214912, -5.479511)).toEqual({ provider: "wikimedia", nameKey: "st ives", lat: 50.215, lon: -5.48 });
    const cache = new InMemoryImageCacheRepository();
    const key = imageCacheKey("fixture", "Bath", 51.38106, -2.35901);
    await cache.put({ ...key, version: 1, images: [], fetchedAt: new Date(0) });
    expect(await cache.findMany([imageCacheKey("fixture", "bath", 51.3814, -2.3594)])).toHaveLength(1);
    expect(await cache.findMany([imageCacheKey("wikimedia", "bath", 51.3814, -2.3594)])).toHaveLength(0);
    expect(keyString(key)).toBe("fixture|bath|51.381,-2.359");
  });
});

describe("BackgroundQueue", () => {
  it("does nothing until started, runs one job at a time in order, and adds a waiting key once", async () => {
    const errors: string[] = [];
    const queue = new BackgroundQueue((key) => errors.push(key));
    const ran: string[] = [];
    expect(queue.add("a", async () => void ran.push("a"))).toBe(false);
    queue.start();
    let running = 0;
    let most = 0;
    const job = (name: string) => async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      ran.push(name);
      running--;
    };
    expect(queue.add("b", job("b"))).toBe(true);
    expect(queue.add("c", job("c"))).toBe(true);
    expect(queue.add("c", job("c twice"))).toBe(true);
    expect(queue.has("c")).toBe(true);
    expect(queue.add("bad", async () => Promise.reject(new Error("boom")))).toBe(true);
    await queue.idle();
    expect(ran).toEqual(["b", "c"]);
    expect(most).toBe(1);
    expect(errors).toEqual(["bad"]);
    expect(queue.has("c")).toBe(false);

    queue.stop();
    expect(queue.add("d", job("d"))).toBe(false);
  });
});

describe("RetryLater", () => {
  it("pauses a failed key for 10 min, doubling up to 6 h; a success forgets it", () => {
    let now = 0;
    const retry = new RetryLater(() => now);
    const MIN = 60 * 1000;
    expect(retry.waiting("bath")).toBe(false);
    expect(retry.failed("bath")).toBe(10 * MIN);
    expect(retry.waiting("bath")).toBe(true);
    expect(retry.waiting("york")).toBe(false);
    now += 10 * MIN;
    expect(retry.waiting("bath")).toBe(false);
    expect(retry.failed("bath")).toBe(20 * MIN);
    for (let i = 0; i < 10; i++) retry.failed("bath");
    expect(retry.failed("bath")).toBe(6 * 60 * MIN);
    retry.forget("bath");
    expect(retry.waiting("bath")).toBe(false);
    expect(retry.failed("bath")).toBe(10 * MIN);
  });
});

import { describe, expect, it } from "vitest";
import { fakeClock, fakeFetch } from "../geo/test-helpers.js";
import { ImagesUnavailableError } from "./types.js";
import {
  WikimediaImages,
  articleImages,
  commonsImages,
  parseQueryPages,
  pickArticle,
  plain,
  thumbnailUrl,
  titleMatches,
  toImage,
} from "./wikimedia.js";

// Wikimedia could not be reached from where this was written, so these
// answers are built from the MediaWiki API documentation (formatversion=2),
// not recorded. The provider is marked unverified in decision 56 until it
// has been run against the live service.

const BATH = { name: "Bath", lat: 51.38139, lon: -2.3597 };
const UPLOAD = "https://upload.wikimedia.org/wikipedia/commons";

/** One file page as generator=images / generator=geosearch with prop=imageinfo answers it. */
function file(name: string, extra: { width?: number; height?: number; mime?: string; repo?: string; index?: number; meta?: Record<string, unknown> } = {}) {
  const width = extra.width ?? 4000;
  const height = extra.height ?? 3000;
  const enc = name.replace(/ /g, "_");
  return {
    ns: 6,
    title: `File:${name}`,
    ...(extra.index !== undefined ? { index: extra.index } : {}),
    imagerepository: extra.repo ?? "shared",
    imageinfo: [
      {
        url: `${UPLOAD}/a/ab/${enc}`,
        descriptionurl: `https://commons.wikimedia.org/wiki/File:${enc}`,
        descriptionshorturl: "https://commons.wikimedia.org/w/index.php?curid=1",
        width,
        height,
        size: 1_000_000,
        mime: extra.mime ?? "image/jpeg",
        ...(width > 1280
          ? { thumburl: `${UPLOAD}/thumb/a/ab/${enc}/1280px-${enc}`, thumbwidth: 1280, thumbheight: Math.round((1280 * height) / width) }
          : {}),
        extmetadata: {
          Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Someone" title="User:Someone">Some&#32;One</a>', source: "commons-desc-page" },
          LicenseShortName: { value: "CC BY-SA 4.0", source: "commons-desc-page", hidden: "" },
          LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0", source: "commons-desc-page", hidden: "" },
          ObjectName: { value: name.replace(/\.\w+$/, ""), source: "description" },
          ...extra.meta,
        },
      },
    ],
  };
}

const searchAnswer = {
  batchcomplete: true,
  query: {
    pages: [
      // Bath, Maine is ranked first here on purpose: it is too far away.
      { pageid: 1, ns: 0, title: "Bath, Maine", index: 1, coordinates: [{ lat: 43.91, lon: -69.82, primary: true, globe: "earth" }], pageimage: "Bath_Maine.jpg" },
      { pageid: 2, ns: 0, title: "Bath", index: 2, pageprops: { disambiguation: "" } },
      { pageid: 3, ns: 0, title: "Bath Abbey", index: 3, coordinates: [{ lat: 51.3815, lon: -2.3587, primary: true, globe: "earth" }], pageimage: "Bath_Abbey.jpg" },
      { pageid: 4, ns: 0, title: "Bath, Somerset", index: 4, coordinates: [{ lat: 51.38, lon: -2.36, primary: true, globe: "earth" }], pageimage: "Royal_Crescent_Bath.jpg" },
    ],
  },
};

const articleImagesAnswer = {
  batchcomplete: true,
  query: {
    pages: [
      file("Roman Baths in Bath Spa, England - July 2006.jpg", { width: 3000, height: 2000 }),
      file("Royal Crescent Bath.jpg", { width: 5000, height: 2500 }),
      file("Bath UK locator map.svg", { mime: "image/svg+xml" }),
      file("Flag of England.png", { mime: "image/png" }),
      file("Coat of arms of Bath.jpg"),
      file("Bath Abbey tiny.jpg", { width: 300, height: 200 }),
      file("Bath panorama.jpg", { width: 9000, height: 1500 }),
      file("Some local fair use.jpg", { repo: "local" }),
      file("Non free poster.jpg", { meta: { NonFree: { value: "true" } } }),
      file("No licence.jpg", { meta: { LicenseShortName: { value: "" } } }),
    ],
  },
};

const commonsAnswer = {
  batchcomplete: true,
  query: {
    pages: [
      file("Pulteney Bridge at dusk.jpg", { index: 2, width: 1024, height: 768 }),
      file("Bath Abbey west front.jpg", { index: 1 }),
      // Already in the article's pictures: not twice.
      file("Royal Crescent Bath.jpg", { index: 3, width: 5000, height: 2500 }),
    ],
  },
};

function provider(answers: Parameters<typeof fakeFetch>[0]) {
  const fetch = fakeFetch(answers);
  const clock = fakeClock();
  const images = new WikimediaImages({
    userAgent: "there-and-back/test (self-hosted holiday planner; https://example.test)",
    wikipediaApi: "https://wiki.example.test/w/api.php",
    commonsApi: "https://commons.example.test/w/api.php",
    fetch,
    ...clock,
  });
  return { images, fetch, clock };
}

describe("WikimediaImages.find", () => {
  it("searches the article, takes its photos (lead image first), then fills up from Commons nearby", async () => {
    const { images, fetch, clock } = provider([
      { status: 200, body: searchAnswer },
      { status: 200, body: articleImagesAnswer },
      { status: 200, body: commonsAnswer },
    ]);
    const found = await images.find({ ...BATH, country: "United Kingdom" });
    expect(found.map((i) => i.title)).toEqual([
      "Royal Crescent Bath", // the lead image
      "Roman Baths in Bath Spa, England - July 2006",
      "Bath Abbey west front", // Commons, nearest first
      "Pulteney Bridge at dusk",
    ]);
    expect(found[0]).toEqual({
      url: `${UPLOAD}/thumb/a/ab/Royal_Crescent_Bath.jpg/1280px-Royal_Crescent_Bath.jpg`,
      thumbUrl: `${UPLOAD}/thumb/a/ab/Royal_Crescent_Bath.jpg/330px-Royal_Crescent_Bath.jpg`,
      width: 1280,
      height: 640,
      title: "Royal Crescent Bath",
      credit: "Some One",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
      sourcePageUrl: "https://commons.wikimedia.org/wiki/File:Royal_Crescent_Bath.jpg",
    });
    // A picture smaller than the large width keeps its original.
    expect(found[3]).toMatchObject({ url: `${UPLOAD}/a/ab/Pulteney_Bridge_at_dusk.jpg`, width: 1024, height: 768 });

    expect(fetch.calls).toHaveLength(3);
    const [search, imgs, commons] = fetch.calls.map((c) => new URL(c.url));
    for (const u of [search!, imgs!, commons!]) {
      expect(u.searchParams.get("action")).toBe("query");
      expect(u.searchParams.get("format")).toBe("json");
      expect(u.searchParams.get("formatversion")).toBe("2");
      expect(u.searchParams.get("maxlag")).toBe("5");
    }
    expect(search!.host).toBe("wiki.example.test");
    expect(search!.searchParams.get("generator")).toBe("search");
    expect(search!.searchParams.get("gsrsearch")).toBe("Bath");
    expect(imgs!.searchParams.get("generator")).toBe("images");
    expect(imgs!.searchParams.get("titles")).toBe("Bath, Somerset");
    expect(imgs!.searchParams.get("iiurlwidth")).toBe("1280");
    expect(commons!.host).toBe("commons.example.test");
    expect(commons!.searchParams.get("generator")).toBe("geosearch");
    expect(commons!.searchParams.get("ggsnamespace")).toBe("6");
    expect(commons!.searchParams.get("ggscoord")).toBe("51.38139|-2.3597");
    // The User-Agent names the app, as Wikimedia asks; requests are spaced.
    const headers = new Headers(fetch.calls[0]!.init?.headers);
    expect(headers.get("user-agent")).toBe("there-and-back/test (self-hosted holiday planner; https://example.test)");
    expect(clock.sleeps.length).toBeGreaterThanOrEqual(2);
  });

  it("falls back to the articles around the coordinates whose title is the name", async () => {
    const { images, fetch } = provider([
      { status: 200, body: { batchcomplete: true } }, // the search found nothing
      {
        status: 200,
        body: {
          query: {
            pages: [
              { title: "The Crown, Bath", index: 1, coordinates: [{ lat: 51.38, lon: -2.36 }] },
              { title: "Bath (city)", index: 2, coordinates: [{ lat: 51.38, lon: -2.36 }], pageimage: "Royal_Crescent_Bath.jpg" },
            ],
          },
        },
      },
      { status: 200, body: articleImagesAnswer },
      { status: 200, body: { batchcomplete: true } },
    ]);
    const found = await images.find(BATH);
    expect(new URL(fetch.calls[1]!.url).searchParams.get("generator")).toBe("geosearch");
    expect(new URL(fetch.calls[2]!.url).searchParams.get("titles")).toBe("Bath (city)");
    expect(found.map((i) => i.title)).toEqual(["Royal Crescent Bath", "Roman Baths in Bath Spa, England - July 2006"]);
  });

  it("with no article, only Commons; with nothing at all, []", async () => {
    const { images } = provider([{ status: 200, body: { batchcomplete: true } }]);
    expect(await images.find({ name: "Nowhere", lat: 0, lon: 0 })).toEqual([]);
  });

  it("maxlag, other API errors and HTTP errors are 'unavailable' (not 'no pictures')", async () => {
    const maxlag = { error: { code: "maxlag", info: "Waiting for a database server: 7 seconds lagged." } };
    await expect(provider([{ status: 200, body: maxlag }]).images.find(BATH)).rejects.toBeInstanceOf(ImagesUnavailableError);
    await expect(provider([{ status: 403, text: "forbidden" }]).images.find(BATH)).rejects.toBeInstanceOf(ImagesUnavailableError);
    await expect(provider([{ throws: new TypeError("fetch failed") }]).images.find(BATH)).rejects.toBeInstanceOf(ImagesUnavailableError);
    await expect(provider([{ status: 200, text: "<html>" }]).images.find(BATH)).rejects.toBeInstanceOf(ImagesUnavailableError);
  });

  it("an empty name asks nothing", async () => {
    const { images, fetch } = provider([{ status: 200, body: searchAnswer }]);
    expect(await images.find({ name: "  ", lat: 1, lon: 1 })).toEqual([]);
    expect(fetch.calls).toHaveLength(0);
  });
});

describe("the parts", () => {
  it("parseQueryPages: pages, [] without query, errors throw", () => {
    expect(parseQueryPages(JSON.stringify(searchAnswer))).toHaveLength(4);
    expect(parseQueryPages('{"batchcomplete":true}')).toEqual([]);
    expect(() => parseQueryPages('{"error":{"code":"maxlag","info":"lagged"}}')).toThrow(/error \(maxlag\)/);
  });

  it("pickArticle: near, not a disambiguation page, the name's own title first", () => {
    expect(pickArticle(searchAnswer.query.pages, BATH)).toEqual({ title: "Bath, Somerset", pageimage: "Royal_Crescent_Bath.jpg" });
    // Without a title that is the name, the best-ranked near article; with titleMustMatch, none.
    const pages = [searchAnswer.query.pages[2]];
    expect(pickArticle(pages, BATH)).toEqual({ title: "Bath Abbey", pageimage: "Bath_Abbey.jpg" });
    expect(pickArticle(pages, BATH, { titleMustMatch: true })).toBeNull();
    // Only far away ones: none.
    expect(pickArticle([searchAnswer.query.pages[0]], BATH)).toBeNull();
  });

  it("titleMatches ignores case, accents and a qualifier", () => {
    expect(titleMatches("Bath, Somerset", "bath")).toBe(true);
    expect(titleMatches("Bath (city)", "Bath")).toBe(true);
    expect(titleMatches("Bathgate", "Bath")).toBe(false);
    expect(titleMatches("Nîmes", "Nimes")).toBe(true);
  });

  it("toImage keeps photos and drops maps, flags, arms, svg, small, extreme, local and non-free files", () => {
    const kept = articleImages(articleImagesAnswer.query.pages, "Royal_Crescent_Bath.jpg");
    expect(kept.map((i) => i.title)).toEqual(["Royal Crescent Bath", "Roman Baths in Bath Spa, England - July 2006"]);
    expect(toImage(file("Bath Abbey.webp", { mime: "image/webp" }))).not.toBeNull();
    expect(toImage(file("Bath Abbey.gif", { mime: "image/gif" }))).toBeNull();
    expect(toImage(file("Bath logo.jpg"))).toBeNull();
    expect(toImage(file("Map of Somerset.jpg"))).toBeNull();
    expect(toImage(file("Tall strip.jpg", { width: 800, height: 2000 }))).toBeNull();
    // No author: still credited, as unknown.
    expect(toImage(file("Bath Abbey.jpg", { meta: { Artist: { value: "" } } }))?.credit).toBe("Unknown author");
  });

  it("toImage only accepts Wikimedia's own URLs", () => {
    const f = file("Bath Abbey.jpg");
    f.imageinfo[0]!.url = "https://evil.example/a/ab/Bath_Abbey.jpg";
    delete (f.imageinfo[0] as { thumburl?: string }).thumburl;
    expect(toImage(f)).toBeNull();
    const g = file("Bath Abbey.jpg");
    g.imageinfo[0]!.descriptionurl = "https://evil.example/wiki/File:Bath_Abbey.jpg";
    expect(toImage(g)).toBeNull();
  });

  it("commonsImages: nearest first, without doubles", () => {
    expect(commonsImages(commonsAnswer.query.pages).map((i) => i.title)).toEqual([
      "Bath Abbey west front",
      "Pulteney Bridge at dusk",
      "Royal Crescent Bath",
    ]);
  });

  it("thumbnailUrl builds Wikimedia's thumbnail path", () => {
    expect(thumbnailUrl(`${UPLOAD}/a/ab/Bath.jpg`, 330)).toBe(`${UPLOAD}/thumb/a/ab/Bath.jpg/330px-Bath.jpg`);
    expect(thumbnailUrl("https://upload.wikimedia.org/wikipedia/en/4/4f/X.jpg", 330)).toBe(
      "https://upload.wikimedia.org/wikipedia/en/thumb/4/4f/X.jpg/330px-X.jpg",
    );
    expect(thumbnailUrl("https://example.test/a/ab/Bath.jpg", 330)).toBeNull();
  });

  it("plain: the text of extmetadata's HTML, on one line", () => {
    expect(plain('<span class="fn">Jane &amp; John</span>\n<br/>Doe')).toBe("Jane & John Doe");
    expect(plain("&#x41;&#66;&nbsp;c")).toBe("AB c");
    expect(plain(undefined)).toBe("");
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fakeClock, fakeFetch, type FakeAnswer } from "../geo/test-helpers.js";
import { ImagesUnavailableError } from "./types.js";
import {
  WikimediaImages,
  articleFiles,
  articleImages,
  candidateFiles,
  cleanUploadUrl,
  commonsImages,
  parseQueryPages,
  pickArticle,
  plain,
  thumbnailUrl,
  titleMatches,
  toImage,
  type FilePage,
} from "./wikimedia.js";

// The answers are real: recorded from the live API by
// scripts/record-image-fixtures.ts (Commons' nearby photos cut to eight).
// The two "not now" answers that cannot be asked for (HTTP 429 from the
// edge, "search is too busy") were saved from live answers by hand.

function sample(name: string): string {
  return readFileSync(new URL(`./fixtures/samples/${name}`, import.meta.url), "utf8");
}
const ok = (name: string): FakeAnswer => ({ status: 200, text: sample(name) });
const pagesOf = (name: string) => parseQueryPages(sample(name));
const filesOf = (name: string) => pagesOf(name) as FilePage[];

/** A saved "not now" answer, as the fake fetch replays it. */
function busy(name: string): FakeAnswer {
  const s = JSON.parse(sample(name)) as { status: number; retryAfter: string | null; body?: unknown; text?: string; contentType?: string };
  return {
    status: s.status,
    ...(s.body !== undefined ? { body: s.body } : { text: s.text ?? "" }),
    headers: {
      "content-type": s.contentType ?? "application/json; charset=utf-8",
      ...(s.retryAfter ? { "retry-after": s.retryAfter } : {}),
    },
  };
}

const BATH = { name: "Bath", lat: 51.38139, lon: -2.3597 };
const EDINBURGH = { name: "Edinburgh", lat: 55.95335, lon: -3.18837 };
const ST_IVES_CORNWALL = { name: "St Ives", lat: 50.21491, lon: -5.47951 };
const ST_IVES_CAMBS = { name: "St Ives", lat: 52.3337, lon: -0.0753 };
const KYOTO = { name: "Kyoto", lat: 35.0116, lon: 135.7681 };
const COTTAGE = { name: "Holiday cottage", lat: 51.3787, lon: -2.3456 };
const UPLOAD = "https://upload.wikimedia.org/wikipedia/commons";

const BATH_ANSWERS = [ok("bath-search.json"), ok("bath-files.json"), ok("bath-file-info.json")];

function provider(answers: FakeAnswer[], options: { busyRetries?: number } = {}) {
  const fetch = fakeFetch(answers);
  const clock = fakeClock();
  const images = new WikimediaImages({
    userAgent: "there-and-back/test (self-hosted holiday planner; https://example.test)",
    wikipediaApi: "https://wiki.example.test/w/api.php",
    commonsApi: "https://commons.example.test/w/api.php",
    fetch,
    ...clock,
    ...options,
  });
  return { images, fetch, clock };
}

describe("WikimediaImages.find, on recorded answers", () => {
  it("Bath: the Somerset article, its lead image first, five more of its photos", async () => {
    const { images, fetch, clock } = provider(BATH_ANSWERS);
    const found = await images.find(BATH);
    expect(found.map((i) => i.title)).toEqual([
      "Roman Baths in Bath Spa, England - July 2006", // the lead image
      "Bath Abbey Nave Fan Vaulting, Somerset, UK - Diliff",
      "Bath Abbey Exterior, Somerset, UK - Diliff",
      "Bath Abbey 2024 01",
      "Galería de Arte Victoria, Bath, Inglaterra, 2014-08-12, DD 54",
      "Bathwick Hill, Bath, Somerset, UK - Diliff",
    ]);
    // The original is 2638 × 2296: stored as Wikimedia's standard 1280 and 330 px thumbnails,
    // on upload.wikimedia.org, without the tracking query the API adds to the original's URL.
    expect(found[0]).toEqual({
      url: `${UPLOAD}/thumb/0/08/Roman_Baths_in_Bath_Spa%2C_England_-_July_2006.jpg/1280px-Roman_Baths_in_Bath_Spa%2C_England_-_July_2006.jpg`,
      thumbUrl: `${UPLOAD}/thumb/0/08/Roman_Baths_in_Bath_Spa%2C_England_-_July_2006.jpg/330px-Roman_Baths_in_Bath_Spa%2C_England_-_July_2006.jpg`,
      width: 1280,
      height: 1114,
      title: "Roman Baths in Bath Spa, England - July 2006",
      credit: "Diliff",
      license: "CC BY 2.5",
      licenseUrl: "https://creativecommons.org/licenses/by/2.5",
      sourcePageUrl: "https://commons.wikimedia.org/wiki/File:Roman_Baths_in_Bath_Spa,_England_-_July_2006.jpg",
    });

    // Three requests: the search, the article's files, the details of the likeliest.
    expect(fetch.calls).toHaveLength(3);
    const [search, files, info] = fetch.calls.map((c) => new URL(c.url));
    for (const u of [search!, files!, info!]) {
      expect(u.host).toBe("wiki.example.test");
      expect(u.searchParams.get("action")).toBe("query");
      expect(u.searchParams.get("formatversion")).toBe("2");
      expect(u.searchParams.get("maxlag")).toBe("5");
    }
    expect(search!.searchParams.get("generator")).toBe("search");
    expect(search!.searchParams.get("gsrsearch")).toBe("Bath");
    expect(files!.searchParams.get("titles")).toBe("Bath, Somerset");
    expect(files!.searchParams.get("prop")).toBe("images");
    expect(files!.searchParams.get("imlimit")).toBe("max");
    const asked = info!.searchParams.get("titles")!.split("|");
    expect(asked[0]).toBe("File:Roman Baths in Bath Spa, England - July 2006.jpg");
    expect(asked.length).toBeLessThanOrEqual(20);
    expect(info!.searchParams.get("prop")).toBe("imageinfo");
    // The User-Agent names the app, as Wikimedia asks; requests are spaced.
    expect(new Headers(fetch.calls[0]!.init?.headers).get("user-agent")).toBe(
      "there-and-back/test (self-hosted holiday planner; https://example.test)",
    );
    expect(clock.sleeps.length).toBeGreaterThanOrEqual(2);
  });

  it("Edinburgh: the lead image is found although the article lists 92 files and it comes 76th", async () => {
    const files = articleFiles(pagesOf("edinburgh-files.json"));
    expect(files).toHaveLength(92);
    expect(files.indexOf("File:Skyline of Edinburgh.jpg")).toBeGreaterThan(50);
    const { images } = provider([ok("edinburgh-search.json"), ok("edinburgh-files.json"), ok("edinburgh-file-info.json")]);
    const found = await images.find(EDINBURGH);
    expect(found).toHaveLength(6);
    expect(found[0]).toMatchObject({ title: "Skyline of Edinburgh", license: "CC BY 2.0" });
  });

  it("St Ives: the coordinates choose Cornwall's although the search ranks Cambridgeshire's higher", async () => {
    const pages = pagesOf("st-ives-search.json");
    expect(pickArticle(pages, ST_IVES_CORNWALL)).toEqual({ title: "St Ives, Cornwall", pageimage: "Stives1.jpg" });
    expect(pickArticle(pages, ST_IVES_CAMBS)?.title).toBe("St Ives, Cambridgeshire");
    const { images, fetch } = provider([ok("st-ives-search.json"), ok("st-ives-files.json"), ok("st-ives-file-info.json")]);
    const found = await images.find(ST_IVES_CORNWALL);
    expect(new URL(fetch.calls[1]!.url).searchParams.get("titles")).toBe("St Ives, Cornwall");
    expect(found[0]).toMatchObject({ title: "Stives1", license: "Public domain" });
    expect(found).toHaveLength(6);
  });

  it("Kyoto: an English article for a place with a Japanese name", async () => {
    const { images } = provider([ok("kyoto-search.json"), ok("kyoto-files.json"), ok("kyoto-file-info.json")]);
    const found = await images.find(KYOTO);
    expect(found).toHaveLength(6);
    expect(found[0]!.title).toBe("Kiyomizu-dera, Kyoto, November 2016 -02");
  });

  it("no article near the place: Commons photos around it, nearest first", async () => {
    const { images, fetch } = provider([ok("cottage-search.json"), ok("cottage-articles-nearby.json"), ok("cottage-commons-nearby.json")]);
    const found = await images.find(COTTAGE);
    // The search finds an article called "Holiday cottage", but it is not about a place there.
    expect(pickArticle(pagesOf("cottage-search.json"), COTTAGE)).toBeNull();
    expect(new URL(fetch.calls[1]!.url).searchParams.get("generator")).toBe("geosearch");
    const commons = new URL(fetch.calls[2]!.url);
    expect(commons.host).toBe("commons.example.test");
    expect(commons.searchParams.get("ggsnamespace")).toBe("6");
    expect(commons.searchParams.get("ggscoord")).toBe("51.3787|-2.3456");
    expect(found.map((i) => i.title)).toEqual([
      "Bath Spa railway station from above - geograph.org.uk - 962024",
      "Footpath Bathwick Hill - panoramio",
      "Bath Skyline Walk (16652630674)",
      "Bath, UK - panoramio (11)",
      "Bath, UK - panoramio (31)",
      "Bath, UK - panoramio (33)",
    ]);
  });

  it("an empty name asks nothing", async () => {
    const { images, fetch } = provider(BATH_ANSWERS);
    expect(await images.find({ name: "  ", lat: 1, lon: 1 })).toEqual([]);
    expect(fetch.calls).toHaveLength(0);
  });
});

describe("'not now' answers", () => {
  it("search too busy: waits and asks again (5 s, then 10 s)", async () => {
    const { images, fetch, clock } = provider([busy("busy-search.json"), busy("busy-search.json"), ...BATH_ANSWERS]);
    expect(await images.find(BATH)).toHaveLength(6);
    expect(fetch.calls).toHaveLength(5);
    expect(clock.sleeps).toEqual(expect.arrayContaining([5_000, 10_000]));
  });

  it("maxlag: waits the Retry-After the API sends", async () => {
    const { images, clock } = provider([busy("busy-maxlag.json"), ...BATH_ANSWERS]);
    expect(await images.find(BATH)).toHaveLength(6);
    expect(clock.sleeps).toContain(5_000);
  });

  it("HTTP 429 from the edge: waits its Retry-After (23 s) and asks again", async () => {
    const { images, clock } = provider([busy("busy-429.json"), ...BATH_ANSWERS]);
    expect(await images.find(BATH)).toHaveLength(6);
    expect(clock.sleeps).toContain(23_000);
  });

  it("still busy after the retries: unavailable (never 'no pictures')", async () => {
    const { images, fetch, clock } = provider([busy("busy-search.json")], { busyRetries: 3 });
    await expect(images.find(BATH)).rejects.toBeInstanceOf(ImagesUnavailableError);
    expect(fetch.calls).toHaveLength(4);
    expect(clock.sleeps).toEqual(expect.arrayContaining([5_000, 10_000, 20_000]));
  });

  it("a Retry-After over a minute is not waited for", async () => {
    const answer = { status: 200, body: JSON.parse(sample("busy-maxlag.json")).body, headers: { "retry-after": "120" } };
    const { images, fetch } = provider([answer]);
    await expect(images.find(BATH)).rejects.toBeInstanceOf(ImagesUnavailableError);
    expect(fetch.calls).toHaveLength(1);
  });

  it("other errors are unavailable at once", async () => {
    const badValue = { error: { code: "badvalue", info: "Unrecognized value." } };
    for (const answer of [
      { status: 200, body: badValue },
      { status: 403, text: "forbidden" },
      { throws: new TypeError("fetch failed") },
      { status: 200, text: "<html>" },
    ] as FakeAnswer[]) {
      const { images, fetch } = provider([answer]);
      await expect(images.find(BATH)).rejects.toBeInstanceOf(ImagesUnavailableError);
      if (!("throws" in answer)) expect(fetch.calls).toHaveLength(1);
    }
  });
});

describe("the parts", () => {
  it("parseQueryPages: pages, [] without query, errors throw", () => {
    expect(pagesOf("bath-search.json").length).toBeGreaterThan(5);
    expect(parseQueryPages('{"batchcomplete":true}')).toEqual([]);
    expect(() => parseQueryPages(JSON.stringify(JSON.parse(sample("busy-maxlag.json")).body))).toThrow(/error \(maxlag\)/);
  });

  it("pickArticle: near, not a disambiguation page, the name's own title first", () => {
    const pages = pagesOf("bath-search.json");
    // "Bath" (a disambiguation page) is ranked first; "Order of the Bath" has no place.
    expect(pickArticle(pages, BATH)).toEqual({ title: "Bath, Somerset", pageimage: "Roman_Baths_in_Bath_Spa,_England_-_July_2006.jpg" });
    // Far from every result: none.
    expect(pickArticle(pages, { name: "Bath", lat: 43.91, lon: -69.82 })).toBeNull();
    // Geosearch answers every article around; only one whose title is the name will do.
    expect(pickArticle(pagesOf("cottage-articles-nearby.json"), COTTAGE, { titleMustMatch: true })).toBeNull();
  });

  it("titleMatches ignores case, accents and a qualifier", () => {
    expect(titleMatches("Bath, Somerset", "bath")).toBe(true);
    expect(titleMatches("Bath (city)", "Bath")).toBe(true);
    expect(titleMatches("Bathgate", "Bath")).toBe(false);
    expect(titleMatches("Nîmes", "Nimes")).toBe(true);
  });

  it("candidateFiles: photos only, the lead first, then those named for the place, at most 20", () => {
    const files = articleFiles(pagesOf("edinburgh-files.json"));
    const picked = candidateFiles(files, { lead: "Skyline_of_Edinburgh.jpg", name: "Edinburgh" });
    expect(picked[0]).toBe("File:Skyline of Edinburgh.jpg");
    expect(picked.length).toBe(20);
    for (const f of picked) expect(f).toMatch(/\.(jpe?g|png|webp)$/i);
    expect(picked.some((f) => /flag|map|coat of arms/i.test(f))).toBe(false);
    expect(picked[1]).toMatch(/edinburgh/i);
  });

  it("the recorded URLs carry a tracking query; the stored ones do not", () => {
    expect(sample("bath-file-info.json")).toMatch(/\?utm_source=en\.wikipedia\.org&utm_campaign=imageinfo/);
    expect(sample("cottage-commons-nearby.json")).toMatch(/\?utm_source=commons\.wikimedia\.org/);
    const all = [
      ...articleImages(pagesOf("bath-file-info.json")),
      ...articleImages(pagesOf("st-ives-file-info.json")),
      ...commonsImages(pagesOf("cottage-commons-nearby.json")),
    ];
    expect(all.length).toBeGreaterThan(20);
    for (const i of all) {
      for (const u of [i.url, i.thumbUrl]) {
        expect(u.startsWith("https://upload.wikimedia.org/wikipedia/commons/")).toBe(true);
        expect(u).not.toContain("?");
      }
      expect(i.sourcePageUrl).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    }
  });

  it("a Commons file is 'shared' through Wikipedia and 'local' through Commons; the other one is not a Commons file", () => {
    const viaWikipedia = filesOf("bath-file-info.json").find((f) => f.title === "File:Bath Abbey 2024 01.jpg")!;
    const viaCommons = filesOf("cottage-commons-nearby.json")[1]!;
    expect(toImage(viaWikipedia, "shared")).not.toBeNull();
    expect(toImage(viaWikipedia, "local")).toBeNull();
    expect(toImage(viaCommons, "local")).not.toBeNull();
    expect(toImage(viaCommons, "shared")).toBeNull();
  });

  it("toImage drops maps, drawings, small, extreme and non-free files", () => {
    const real = () => structuredClone(filesOf("bath-file-info.json").find((f) => f.title === "File:Bath Abbey 2024 01.jpg")!);
    const info = (f: FilePage) => f.imageinfo![0]!;
    expect(toImage(real(), "shared")).toMatchObject({ width: 1280, height: 870, license: "CC BY 4.0" });

    const panorama = filesOf("bath-file-info.json").find((f) => f.title.startsWith("File:Royal Crescent in Bath"))!;
    expect(toImage(panorama, "shared")).toBeNull(); // 7000 × 1095
    const small = real();
    info(small).width = 600;
    expect(toImage(small, "shared")).toBeNull();
    const svg = real();
    info(svg).mime = "image/svg+xml";
    expect(toImage(svg, "shared")).toBeNull();
    const nonFree = real();
    info(nonFree).extmetadata!.NonFree = { value: "true" };
    expect(toImage(nonFree, "shared")).toBeNull();
    const noLicence = real();
    delete info(noLicence).extmetadata!.LicenseShortName;
    expect(toImage(noLicence, "shared")).toBeNull();
    for (const name of ["Map of Bath.jpg", "Flag of England.jpg", "Bath OpenBenches 1234.jpg", "Bath Abbey information board.jpg"]) {
      const f = real();
      f.title = `File:${name}`;
      expect(toImage(f, "shared")).toBeNull();
    }
    const noAuthor = real();
    delete info(noAuthor).extmetadata!.Artist;
    delete info(noAuthor).extmetadata!.Credit;
    expect(toImage(noAuthor, "shared")?.credit).toBe("Unknown author");
  });

  it("toImage only accepts Wikimedia's own URLs", () => {
    const real = () => structuredClone(filesOf("bath-file-info.json").find((f) => f.title === "File:Bath Abbey 2024 01.jpg")!);
    const f = real();
    f.imageinfo![0]!.url = "https://evil.example/wikipedia/commons/2/2a/Bath_Abbey_2024_01.jpg";
    expect(toImage(f, "shared")).toBeNull();
    const g = real();
    g.imageinfo![0]!.descriptionurl = "https://evil.example/wiki/File:Bath_Abbey_2024_01.jpg";
    expect(toImage(g, "shared")).toBeNull();
  });

  it("cleanUploadUrl drops the query; thumbnailUrl builds Wikimedia's thumbnail path", () => {
    expect(cleanUploadUrl(`${UPLOAD}/2/2a/Bath_Abbey_2024_01.jpg?utm_source=en.wikipedia.org&utm_campaign=imageinfo`)).toBe(
      `${UPLOAD}/2/2a/Bath_Abbey_2024_01.jpg`,
    );
    expect(cleanUploadUrl("http://upload.wikimedia.org/x.jpg")).toBeNull();
    expect(cleanUploadUrl("https://thumb.wikimedia.org/x.jpg")).toBeNull();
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

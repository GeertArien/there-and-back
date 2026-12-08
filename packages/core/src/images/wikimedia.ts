import { z } from "zod";
import { detail, geoRequest, parseJson, parseRetryAfter, RateLimiter, realSleep, type HttpOptions } from "../geo/http.js";
import { greatCircleMeters } from "../geo/math.js";
import { GeoUnavailableError } from "../geo/types.js";
import { ImagesUnavailableError, MAX_PLACE_IMAGES, type PlaceImage, type PlaceImageProvider, type PlaceImageQuery } from "./types.js";

// Pictures from Wikipedia and Wikimedia Commons, through the public
// MediaWiki Action API (no key). For a place:
//
// 1. find its English Wikipedia article: a full-text search for the name,
//    keeping the best-ranked article that is not a disambiguation page and
//    whose coordinates are near the place (so Bath is the Somerset city,
//    not Bath, Maine, and St Ives the one at the given coordinates).
//    Prefer a title that is the name ("Bath, Somerset", "Annecy"); if the
//    search finds none, the articles around the coordinates (geosearch)
//    whose title is the name;
// 2. the article's own pictures: the names of the files it uses, then the
//    licence details of the likeliest twenty (the lead image, the one the
//    article is known by, first, then those whose file name names the
//    place); shown in that order, then the largest;
// 3. when the article gives fewer than MIN_FROM_ARTICLE, geotagged photos
//    on Commons near the coordinates, nearest first.
//
// Three to five requests per place, one after the other with a gap, with a
// User-Agent that names the app and where it comes from, as the Wikimedia
// User-Agent policy asks, and `maxlag` because these lookups run in the
// background (API etiquette). Answers that say "not now" (HTTP 429, maxlag,
// "search is too busy") are retried a few times, after the Retry-After the
// service sends or a growing pause; if they keep coming the lookup fails as
// unavailable, which is never cached as "no pictures" (PlaceImageService
// tries again later).
//
// Only freely licensed photographs from Commons are kept: no maps, flags,
// coats of arms, logos or drawings, no small files, nothing non-free
// (Wikipedia's own "fair use" files). The browser loads the pictures straight
// from upload.wikimedia.org, so the stored URLs are thumbnails at two of
// Wikimedia's standard widths, built from the original's URL without the
// tracking query the API adds; every picture carries its author, licence
// and file page for the attribution line.
//
// The response shapes were recorded from the live API (see
// scripts/record-image-fixtures.ts and src/images/fixtures/samples).

export const DEFAULT_WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php";
export const DEFAULT_COMMONS_API = "https://commons.wikimedia.org/w/api.php";

export interface WikimediaOptions extends HttpOptions {
  /** Names the app and where it comes from; no personal details. */
  userAgent: string;
  wikipediaApi?: string;
  commonsApi?: string;
  /** Gap between requests. Default 500 ms. */
  minIntervalMs?: number;
  /** How often a "not now" API answer (maxlag, too busy) is retried. Default 3. */
  busyRetries?: number;
}

/**
 * Wikimedia's standard thumbnail widths. Other widths are refused by the
 * thumbnail server (HTTP 400, checked live), so these are the only two used.
 */
export const LARGE_WIDTH = 1280;
export const THUMB_WIDTH = 330;
/** How far an article's coordinates may be from the place and still be about it. */
const ARTICLE_RADIUS_M = 25_000;
/** Commons photos this close to the place fill up the list. */
const COMMONS_RADIUS_M = 3_000;
/** With fewer pictures than this from the article, Commons is asked too. */
const MIN_FROM_ARTICLE = 3;
/** Smaller pictures look poor full width on a phone. */
const MIN_WIDTH = 640;
const MIN_HEIGHT = 400;
/** Very wide panoramas and very tall strips do not fit a card or a slideshow. */
const MAX_ASPECT = 3;
const MIN_ASPECT = 0.5;
/** API error codes that mean "not now": worth a retry after a pause. */
const BUSY_CODES = new Set(["maxlag", "cirrussearch-too-busy-error", "ratelimited", "readonly"]);
/** The pause before retrying a busy answer without Retry-After: 5, 10, 20 s. */
const BUSY_PAUSE_MS = 5_000;
/** A Retry-After longer than this is not waited for: the lookup fails and is tried later. */
const MAX_BUSY_WAIT_MS = 60_000;

const PHOTO_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * File names that are rarely photos of the place: maps, flags, heraldry,
 * logos, icons, diagrams and the like. A photo whose name contains one of
 * these words is lost too; there are enough others.
 */
const NOT_A_PHOTO =
  /\b(maps?|karte|carte|locator|location|locmap|flag|flags|coat[ _-]?of[ _-]?arms|coa|arms|blason|wappen|crest|escutcheon|seal|emblem|logo|icon|symbol|signature|diagram|chart|plan|graph|banner|button|portal|information[ _-]?board|signpost|plaque|openbenches|inscription|wikiquote|wiktionary|wikisource|wikivoyage|commons-logo|ambox|question[ _-]?book|edit-clear|disambig)\b/i;

const coordinate = z.object({ lat: z.number(), lon: z.number() });
const articlePage = z.object({
  title: z.string(),
  index: z.number().optional(),
  missing: z.boolean().optional(),
  coordinates: z.array(coordinate).optional(),
  pageprops: z.record(z.unknown()).optional(),
  pageimage: z.string().optional(),
});
const metaValue = z.object({ value: z.unknown() }).partial();
const imageInfo = z.object({
  url: z.string(),
  descriptionurl: z.string(),
  width: z.number(),
  height: z.number(),
  mime: z.string().optional(),
  extmetadata: z.record(metaValue).optional(),
});
const filePage = z.object({
  title: z.string(),
  index: z.number().optional(),
  imagerepository: z.string().optional(),
  imageinfo: z.array(imageInfo).optional(),
});
export type FilePage = z.infer<typeof filePage>;
const queryAnswer = z.object({
  error: z.object({ code: z.string(), info: z.string().optional() }).optional(),
  query: z.object({ pages: z.array(z.unknown()).optional() }).optional(),
});

/**
 * Where a file lives, as an API answer says it. Asked through Wikipedia, a
 * Commons file is "shared" (Wikipedia's own files are "local" and mostly
 * non-free); asked through Commons, its own files are "local".
 */
export type Repository = "shared" | "local";

export class WikimediaImages implements PlaceImageProvider {
  readonly id = "wikimedia";
  /** 2: real answers (query strings, Commons' own files, recorded shapes). */
  readonly version = 2;
  private readonly limiter: RateLimiter;
  private readonly wikipediaApi: string;
  private readonly commonsApi: string;

  constructor(private readonly options: WikimediaOptions) {
    this.limiter = new RateLimiter(options.minIntervalMs ?? 500, options);
    this.wikipediaApi = options.wikipediaApi ?? DEFAULT_WIKIPEDIA_API;
    this.commonsApi = options.commonsApi ?? DEFAULT_COMMONS_API;
  }

  async find(q: PlaceImageQuery): Promise<PlaceImage[]> {
    const name = q.name.trim();
    if (!name) return [];
    const article =
      pickArticle(await this.pages(this.wikipediaApi, articleSearchParams(name)), q) ??
      pickArticle(await this.pages(this.wikipediaApi, articleGeoParams(q)), q, { titleMustMatch: true });

    const images: PlaceImage[] = [];
    if (article) {
      // Two steps: an article can use hundreds of files (Edinburgh: 92) and
      // the API lists them by name, so asking for their details at once
      // cut the list at 50 and lost the lead image. First the names, then
      // the details of the likeliest.
      const files = articleFiles(await this.pages(this.wikipediaApi, articleFilesParams(article.title)));
      const candidates = candidateFiles(files, { lead: article.pageimage, name });
      if (candidates.length > 0) {
        const pages = await this.pages(this.wikipediaApi, fileInfoParams(candidates));
        images.push(...articleImages(pages, { lead: article.pageimage, name }));
      }
    }
    if (images.length < MIN_FROM_ARTICLE) {
      const nearby = commonsImages(await this.pages(this.commonsApi, commonsGeoParams(q)));
      for (const image of nearby) if (!images.some((i) => i.url === image.url)) images.push(image);
    }
    return images.slice(0, MAX_PLACE_IMAGES);
  }

  /** One API call; the pages of its answer (any order: callers sort). "Not now" answers are retried. */
  private async pages(api: string, params: Record<string, string>): Promise<unknown[]> {
    const search = new URLSearchParams({ action: "query", format: "json", formatversion: "2", maxlag: "5", ...params });
    const retries = this.options.busyRetries ?? 3;
    const sleep = this.options.sleep ?? realSleep;
    const now = this.options.now ?? Date.now;
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await geoRequest(
          {
            url: `${api}?${search}`,
            init: { headers: { "User-Agent": this.options.userAgent, Accept: "application/json" } },
            service: "Wikimedia",
            limiter: this.limiter,
          },
          // geoRequest waits out HTTP 429 itself, after its Retry-After.
          this.options,
        );
      } catch (err) {
        if (err instanceof GeoUnavailableError) throw new ImagesUnavailableError(err.message, { cause: err });
        throw err;
      }
      if (res.status !== 200) throw new ImagesUnavailableError(`Wikimedia answered HTTP ${res.status}${detail(res.text)}`);
      const answer = parseAnswer(res.text);
      if (!answer.error) return answer.pages;
      const { code, info } = answer.error;
      const asked = parseRetryAfter(res.headers.get("retry-after"), now());
      const wait = asked ?? BUSY_PAUSE_MS * 2 ** attempt;
      if (!BUSY_CODES.has(code) || attempt >= retries || wait > MAX_BUSY_WAIT_MS) {
        throw new ImagesUnavailableError(`Wikimedia answered with an error (${code})${detail(info ?? "")}`);
      }
      await sleep(wait);
    }
  }
}

type Answer = { pages: unknown[]; error?: undefined } | { pages?: undefined; error: { code: string; info?: string } };

function parseAnswer(text: string): Answer {
  let json: unknown;
  try {
    json = parseJson(text, "Wikimedia");
  } catch (err) {
    throw new ImagesUnavailableError((err as Error).message);
  }
  const parsed = queryAnswer.safeParse(json);
  if (!parsed.success) throw new ImagesUnavailableError(`Wikimedia sent an unexpected answer${detail(text)}`);
  if (parsed.data.error) return { error: parsed.data.error };
  // No `query` at all: nothing matched.
  return { pages: parsed.data.query?.pages ?? [] };
}

/** Exported for tests: the pages of an Action API answer; an API error (maxlag included) is unavailable. */
export function parseQueryPages(text: string): unknown[] {
  const answer = parseAnswer(text);
  if (answer.error) {
    throw new ImagesUnavailableError(`Wikimedia answered with an error (${answer.error.code})${detail(answer.error.info ?? "")}`);
  }
  return answer.pages;
}

// --- Requests ------------------------------------------------------------------

const ARTICLE_PROPS = {
  prop: "coordinates|pageprops|pageimages",
  ppprop: "disambiguation",
  piprop: "name",
  coprimary: "primary",
  colimit: "max",
};

export function articleSearchParams(name: string): Record<string, string> {
  return { generator: "search", gsrsearch: name, gsrnamespace: "0", gsrlimit: "10", ...ARTICLE_PROPS };
}

export function articleGeoParams(q: PlaceImageQuery): Record<string, string> {
  return {
    generator: "geosearch",
    ggscoord: `${q.lat}|${q.lon}`,
    ggsradius: "10000",
    ggslimit: "50",
    ...ARTICLE_PROPS,
  };
}

// Sizes are computed from the original's (thumbnails keep its aspect), so
// the API is not asked to render anything.
const IMAGE_PROPS = {
  prop: "imageinfo",
  iiprop: "url|size|mime|extmetadata",
  iiextmetadatafilter: "Artist|Credit|LicenseShortName|LicenseUrl|NonFree|ObjectName",
  iiextmetadatalanguage: "en",
};

export function articleFilesParams(title: string): Record<string, string> {
  return { titles: title, prop: "images", imlimit: "max" };
}

export function fileInfoParams(files: string[]): Record<string, string> {
  return { titles: files.join("|"), ...IMAGE_PROPS };
}

export function commonsGeoParams(q: PlaceImageQuery): Record<string, string> {
  return {
    generator: "geosearch",
    ggscoord: `${q.lat}|${q.lon}`,
    ggsradius: String(COMMONS_RADIUS_M),
    ggsnamespace: "6",
    ggslimit: "30",
    ...IMAGE_PROPS,
  };
}

// --- Choosing the article --------------------------------------------------------

const normal = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .trim();

/** "Bath", "Bath, Somerset" and "Bath (city)" are titles for the place Bath. */
export function titleMatches(title: string, name: string): boolean {
  const t = normal(title);
  const n = normal(name);
  return t === n || t.startsWith(`${n},`) || t.startsWith(`${n} (`);
}

export interface ArticleChoice {
  title: string;
  /** The lead image's file name, without "File:"; absent when it has none. */
  pageimage?: string;
}

/**
 * Exported for tests. The best-ranked article near the place, preferring a
 * title that is the place's name; with `titleMustMatch` only such a title
 * (geosearch answers every article around, from pubs to bus stations).
 */
export function pickArticle(
  pages: unknown[],
  q: PlaceImageQuery,
  options: { titleMustMatch?: boolean } = {},
): ArticleChoice | null {
  const near = pages
    .map((raw) => articlePage.safeParse(raw))
    .flatMap((p) => (p.success ? [p.data] : []))
    .filter((p) => !p.missing && !(p.pageprops && "disambiguation" in p.pageprops))
    .map((p) => {
      const c = p.coordinates?.[0];
      return { p, m: c ? greatCircleMeters(c, q) : Infinity };
    })
    .filter((x) => x.m <= ARTICLE_RADIUS_M)
    .sort((a, b) => (a.p.index ?? a.m) - (b.p.index ?? b.m));
  const best = near.find((x) => titleMatches(x.p.title, q.name)) ?? (options.titleMustMatch ? undefined : near[0]);
  if (!best) return null;
  return { title: best.p.title, ...(best.p.pageimage ? { pageimage: best.p.pageimage } : {}) };
}

// --- Choosing the pictures ---------------------------------------------------------

/** How many of an article's files are looked at in detail. */
const MAX_CANDIDATES = 20;
const PHOTO_EXTENSION = /\.(jpe?g|png|webp)$/i;

const articleWithFiles = z.object({ images: z.array(z.object({ title: z.string() })).optional() });

/** Exported for tests. The file titles ("File:…") an article uses, from a prop=images answer. */
export function articleFiles(pages: unknown[]): string[] {
  return pages.flatMap((raw) => {
    const page = articleWithFiles.safeParse(raw);
    return page.success ? (page.data.images ?? []).map((i) => i.title) : [];
  });
}

/**
 * Exported for tests. The files worth asking about, by name alone: photo
 * formats, not named like a map or a flag; the lead image first, then
 * those whose name names the place, at most MAX_CANDIDATES.
 */
export function candidateFiles(files: string[], options: { lead?: string; name?: string } = {}): string[] {
  const lead = options.lead ? `File:${options.lead.replace(/_/g, " ")}` : null;
  const name = options.name ? normal(options.name) : null;
  const all = lead ? [lead, ...files] : files;
  const usable = [...new Set(all)].filter(
    (f) => PHOTO_EXTENSION.test(f) && !NOT_A_PHOTO.test(f.replace(/^File:/i, "").replace(/[_.]/g, " ")),
  );
  const rank = (f: string) => (f === lead ? 0 : name !== null && normal(f).includes(name) ? 1 : 2);
  return usable
    .map((f, i) => ({ f, i, r: rank(f) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, MAX_CANDIDATES)
    .map((x) => x.f);
}

/**
 * Exported for tests. The article's pictures that pass the filter: the
 * lead image first, then those whose file name names the place ("Pulteney
 * Bridge, Bath"), then the largest. The API lists them by file name, which
 * says nothing about which ones matter.
 */
export function articleImages(pages: unknown[], options: { lead?: string; name?: string } = {}): PlaceImage[] {
  const lead = options.lead ? normal(`File:${options.lead}`) : null;
  const name = options.name ? normal(options.name) : null;
  const kept = pages.flatMap((raw) => {
    const file = filePage.safeParse(raw);
    if (!file.success) return [];
    const image = toImage(file.data, "shared");
    if (!image) return [];
    const title = normal(file.data.title);
    return [
      {
        image,
        lead: lead !== null && title === lead,
        named: name !== null && title.includes(name),
        area: (file.data.imageinfo?.[0]?.width ?? 0) * (file.data.imageinfo?.[0]?.height ?? 0),
      },
    ];
  });
  kept.sort((a, b) => Number(b.lead) - Number(a.lead) || Number(b.named) - Number(a.named) || b.area - a.area);
  return dedupe(kept.map((k) => k.image));
}

/** Exported for tests. Commons photos near the place that pass the filter, nearest first. */
export function commonsImages(pages: unknown[]): PlaceImage[] {
  const kept = pages.flatMap((raw) => {
    const file = filePage.safeParse(raw);
    if (!file.success) return [];
    const image = toImage(file.data, "local");
    return image ? [{ image, index: file.data.index ?? 0 }] : [];
  });
  kept.sort((a, b) => a.index - b.index);
  return dedupe(kept.map((k) => k.image));
}

function dedupe(images: PlaceImage[]): PlaceImage[] {
  const seen = new Set<string>();
  return images.filter((i) => (seen.has(i.url) ? false : (seen.add(i.url), true)));
}

/**
 * A file page as a picture, or null when it is not one to show: not a
 * Commons file (`repository` says how the answer marks those), not a photo
 * format, non-free, named like a map or a flag, too small, too wide or too
 * tall, or with URLs that are not Wikimedia's.
 */
export function toImage(file: FilePage, repository: Repository): PlaceImage | null {
  if (file.imagerepository !== undefined && file.imagerepository !== repository) return null;
  const info = file.imageinfo?.[0];
  if (!info) return null;
  if (!info.mime || !PHOTO_MIME.has(info.mime)) return null;
  const meta = info.extmetadata ?? {};
  if (truthy(meta.NonFree?.value)) return null;
  const license = plain(meta.LicenseShortName?.value);
  if (!license) return null;
  const fileName = file.title.replace(/^File:/i, "");
  if (NOT_A_PHOTO.test(fileName.replace(/[_.]/g, " "))) return null;
  if (info.width < MIN_WIDTH || info.height < MIN_HEIGHT) return null;
  const aspect = info.width / info.height;
  if (aspect > MAX_ASPECT || aspect < MIN_ASPECT) return null;

  const original = cleanUploadUrl(info.url);
  const sourcePageUrl = cleanPageUrl(info.descriptionurl);
  if (!original || !sourcePageUrl) return null;
  const scaled = info.width > LARGE_WIDTH;
  const url = scaled ? thumbnailUrl(original, LARGE_WIDTH) : original;
  const thumbUrl = info.width > THUMB_WIDTH ? thumbnailUrl(original, THUMB_WIDTH) : original;
  if (!url || !thumbUrl) return null;

  const licenseUrl = httpsUrl(plain(meta.LicenseUrl?.value));
  return {
    url,
    thumbUrl,
    width: scaled ? LARGE_WIDTH : info.width,
    height: scaled ? Math.round((info.height * LARGE_WIDTH) / info.width) : info.height,
    title: cut(plain(meta.ObjectName?.value) || fileName.replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " "), 120),
    credit: cut(plain(meta.Artist?.value) || plain(meta.Credit?.value) || "Unknown author", 120),
    license,
    licenseUrl,
    sourcePageUrl,
  };
}

/**
 * The original's URL on upload.wikimedia.org without the query the API
 * adds (`?utm_source=…&utm_campaign=…`): the file loads the same without
 * it (checked live), and a stored URL should not carry tracking. Null for
 * anything that is not an https URL on that host.
 */
export function cleanUploadUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.host !== "upload.wikimedia.org") return null;
  return `${url.origin}${url.pathname}`;
}

function cleanPageUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !/^(commons\.wikimedia\.org|[a-z-]+\.wikipedia\.org)$/.test(url.host)) return null;
  return `${url.origin}${url.pathname}`;
}

/**
 * The URL of a Wikimedia thumbnail of an original, e.g.
 * …/commons/a/ab/Bath.jpg → …/commons/thumb/a/ab/Bath.jpg/330px-Bath.jpg.
 * Null for a URL that does not have that form. The API's own `thumburl`
 * now points at thumb.wikimedia.org; upload.wikimedia.org serves the same
 * path and is the one host the browser needs.
 */
export function thumbnailUrl(originalUrl: string, width: number): string | null {
  const m = /^(https:\/\/upload\.wikimedia\.org\/wikipedia\/[^/]+)\/([0-9a-f])\/([0-9a-f]{2})\/([^/?#]+)$/.exec(originalUrl);
  if (!m) return null;
  const [, base, a, ab, file] = m;
  return `${base}/thumb/${a}/${ab}/${file}/${width}px-${file}`;
}

function httpsUrl(value: string): string | null {
  if (!value) return null;
  const url = value.startsWith("//") ? `https:${value}` : value;
  return /^https?:\/\//i.test(url) ? url : null;
}

function truthy(value: unknown): boolean {
  return value === true || (typeof value === "string" && value.trim() !== "" && value.trim().toLowerCase() !== "false");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** extmetadata values are HTML; this is their text on one line. */
export function plain(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
      if (e[0] === "#") {
        const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
      }
      return ENTITIES[e.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

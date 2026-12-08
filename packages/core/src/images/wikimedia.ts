import { z } from "zod";
import { detail, geoRequest, parseJson, RateLimiter, type HttpOptions } from "../geo/http.js";
import { greatCircleMeters } from "../geo/math.js";
import { GeoUnavailableError } from "../geo/types.js";
import { ImagesUnavailableError, MAX_PLACE_IMAGES, type PlaceImage, type PlaceImageProvider, type PlaceImageQuery } from "./types.js";

// Pictures from Wikipedia and Wikimedia Commons, through the public
// MediaWiki Action API (no key). For a place:
//
// 1. find its English Wikipedia article: a full-text search for the name,
//    keeping the best-ranked article that is not a disambiguation page and
//    whose coordinates are near the place (so Bath is the Somerset city,
//    not Bath, Maine). Prefer a title that is the name ("Bath, Somerset",
//    "Annecy"); if the search finds none, the articles around the
//    coordinates (geosearch) whose title is the name;
// 2. the article's own pictures with their licence details: the lead image
//    (the one the article is known by) first, then the largest;
// 3. when that gives fewer than MAX_PLACE_IMAGES, geotagged photos on
//    Commons near the coordinates, nearest first.
//
// At most three requests per place, sent one after the other with a gap,
// with a User-Agent that names the app and where it comes from, as the
// Wikimedia User-Agent policy asks, and `maxlag` because these lookups run
// in the background (API etiquette). Only freely licensed photographs from
// Commons are kept: no maps, flags, coats of arms, logos or drawings, no
// small files, nothing that is non-free (local "fair use" files on
// Wikipedia). The browser loads the pictures straight from
// upload.wikimedia.org, so the stored URLs are Wikimedia's thumbnails at
// two of its standard widths, and every picture carries its author,
// licence and file page for the attribution line.
//
// The response shapes follow the MediaWiki API documentation
// (https://www.mediawiki.org/wiki/API:Main_page): generator=search and
// generator=geosearch with prop=coordinates|pageprops|pageimages, and
// generator=images / generator=geosearch on Commons with
// prop=imageinfo&iiprop=url|size|mime|extmetadata. They have not yet been
// checked against the live service from this code (see decision 55).

export const DEFAULT_WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php";
export const DEFAULT_COMMONS_API = "https://commons.wikimedia.org/w/api.php";

export interface WikimediaOptions extends HttpOptions {
  /** Names the app and where it comes from; no personal details. */
  userAgent: string;
  wikipediaApi?: string;
  commonsApi?: string;
  /** Gap between requests. Default 500 ms. */
  minIntervalMs?: number;
}

/** Wikimedia's standard thumbnail widths: other widths are rendered on demand and discouraged. */
export const LARGE_WIDTH = 1280;
export const THUMB_WIDTH = 330;
/** How far an article's coordinates may be from the place and still be about it. */
const ARTICLE_RADIUS_M = 25_000;
/** Commons photos this close to the place fill up the list. */
const COMMONS_RADIUS_M = 3_000;
/** Smaller pictures look poor full width on a phone. */
const MIN_WIDTH = 640;
const MIN_HEIGHT = 400;
/** Very wide panoramas and very tall strips do not fit a card or a slideshow. */
const MAX_ASPECT = 3;
const MIN_ASPECT = 0.5;

const PHOTO_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * File names that are rarely photos of the place: maps, flags, heraldry,
 * logos, icons, diagrams and the like. A photo whose name contains one of
 * these words is lost too; there are enough others.
 */
const NOT_A_PHOTO =
  /\b(maps?|karte|carte|locator|location|locmap|flag|flags|coat[ _-]?of[ _-]?arms|coa|arms|blason|wappen|crest|escutcheon|seal|emblem|logo|icon|symbol|signature|diagram|chart|plan|graph|banner|button|portal|wikiquote|wiktionary|wikisource|wikivoyage|commons-logo|ambox|question[ _-]?book|edit-clear|disambig)\b/i;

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
  thumburl: z.string().optional(),
  thumbwidth: z.number().optional(),
  thumbheight: z.number().optional(),
  extmetadata: z.record(metaValue).optional(),
});
const filePage = z.object({
  title: z.string(),
  index: z.number().optional(),
  imagerepository: z.string().optional(),
  imageinfo: z.array(imageInfo).optional(),
});
const queryAnswer = z.object({
  error: z.object({ code: z.string(), info: z.string().optional() }).optional(),
  query: z.object({ pages: z.array(z.unknown()).optional() }).optional(),
});

export class WikimediaImages implements PlaceImageProvider {
  readonly id = "wikimedia";
  readonly version = 1;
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
      images.push(...articleImages(await this.pages(this.wikipediaApi, articleImagesParams(article.title)), article.pageimage));
    }
    if (images.length < MAX_PLACE_IMAGES) {
      const nearby = commonsImages(await this.pages(this.commonsApi, commonsGeoParams(q)));
      for (const image of nearby) if (!images.some((i) => i.url === image.url)) images.push(image);
    }
    return images.slice(0, MAX_PLACE_IMAGES);
  }

  /** One API call; the pages of its answer (any order: callers sort). */
  private async pages(api: string, params: Record<string, string>): Promise<unknown[]> {
    const search = new URLSearchParams({ action: "query", format: "json", formatversion: "2", maxlag: "5", ...params });
    let res;
    try {
      res = await geoRequest(
        {
          url: `${api}?${search}`,
          init: { headers: { "User-Agent": this.options.userAgent, Accept: "application/json" } },
          service: "Wikimedia",
          limiter: this.limiter,
        },
        this.options,
      );
    } catch (err) {
      if (err instanceof GeoUnavailableError) throw new ImagesUnavailableError(err.message, { cause: err });
      throw err;
    }
    if (res.status !== 200) throw new ImagesUnavailableError(`Wikimedia answered HTTP ${res.status}${detail(res.text)}`);
    return parseQueryPages(res.text);
  }
}

/** Exported for tests: the pages of an Action API answer; an API error (maxlag included) is unavailable. */
export function parseQueryPages(text: string): unknown[] {
  let json: unknown;
  try {
    json = parseJson(text, "Wikimedia");
  } catch (err) {
    throw new ImagesUnavailableError((err as Error).message);
  }
  const parsed = queryAnswer.safeParse(json);
  if (!parsed.success) throw new ImagesUnavailableError(`Wikimedia sent an unexpected answer${detail(text)}`);
  if (parsed.data.error) {
    throw new ImagesUnavailableError(`Wikimedia answered with an error (${parsed.data.error.code})${detail(parsed.data.error.info ?? "")}`);
  }
  // No `query` at all: nothing matched.
  return parsed.data.query?.pages ?? [];
}

// --- Requests ------------------------------------------------------------------

const ARTICLE_PROPS = {
  prop: "coordinates|pageprops|pageimages",
  ppprop: "disambiguation",
  piprop: "name",
  coprimary: "primary",
  colimit: "max",
};

function articleSearchParams(name: string): Record<string, string> {
  return { generator: "search", gsrsearch: name, gsrnamespace: "0", gsrlimit: "10", ...ARTICLE_PROPS };
}

function articleGeoParams(q: PlaceImageQuery): Record<string, string> {
  return {
    generator: "geosearch",
    ggscoord: `${q.lat}|${q.lon}`,
    ggsradius: "10000",
    ggslimit: "50",
    ...ARTICLE_PROPS,
  };
}

const IMAGE_PROPS = {
  prop: "imageinfo",
  iiprop: "url|size|mime|extmetadata",
  iiurlwidth: String(LARGE_WIDTH),
  iiextmetadatafilter: "Artist|Credit|LicenseShortName|LicenseUrl|NonFree|ObjectName",
  iiextmetadatalanguage: "en",
};

function articleImagesParams(title: string): Record<string, string> {
  return { titles: title, generator: "images", gimlimit: "50", ...IMAGE_PROPS };
}

function commonsGeoParams(q: PlaceImageQuery): Record<string, string> {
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

/** Exported for tests. The article's pictures that pass the filter: the lead image first, then the largest. */
export function articleImages(pages: unknown[], leadImage?: string): PlaceImage[] {
  const lead = leadImage ? normal(`File:${leadImage}`) : null;
  const kept = pages.flatMap((raw) => {
    const file = filePage.safeParse(raw);
    if (!file.success) return [];
    const image = toImage(file.data);
    if (!image) return [];
    return [{ image, lead: lead !== null && normal(file.data.title) === lead, area: image.width * image.height }];
  });
  kept.sort((a, b) => Number(b.lead) - Number(a.lead) || b.area - a.area);
  return dedupe(kept.map((k) => k.image));
}

/** Exported for tests. Commons photos near the place that pass the filter, nearest first. */
export function commonsImages(pages: unknown[]): PlaceImage[] {
  const kept = pages.flatMap((raw) => {
    const file = filePage.safeParse(raw);
    if (!file.success) return [];
    const image = toImage(file.data);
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
 * A file page as a picture, or null when it is not one to show: not on
 * Commons, not a photo format, non-free, named like a map or a flag, too
 * small, too wide or too tall, or with URLs that are not Wikimedia's.
 */
export function toImage(file: z.infer<typeof filePage>): PlaceImage | null {
  // Files on Wikipedia itself ("local") are mostly non-free; Commons only.
  if (file.imagerepository !== undefined && file.imagerepository !== "shared") return null;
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

  const scaled = info.thumburl && info.thumbwidth && info.thumbheight && info.thumbwidth < info.width;
  const url = scaled ? info.thumburl! : info.url;
  const width = scaled ? info.thumbwidth! : info.width;
  const height = scaled ? info.thumbheight! : info.height;
  const thumbUrl = info.width > THUMB_WIDTH ? thumbnailUrl(info.url, THUMB_WIDTH) : info.url;
  const sourcePageUrl = info.descriptionurl;
  if (!isUploadUrl(url) || !thumbUrl || !isUploadUrl(thumbUrl) || !isWikimediaPage(sourcePageUrl)) return null;

  const licenseUrl = httpsUrl(plain(meta.LicenseUrl?.value));
  return {
    url,
    thumbUrl,
    width,
    height,
    title: cut(plain(meta.ObjectName?.value) || fileName.replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " "), 120),
    credit: cut(plain(meta.Artist?.value) || plain(meta.Credit?.value) || "Unknown author", 120),
    license,
    licenseUrl,
    sourcePageUrl,
  };
}

/**
 * The URL of a Wikimedia thumbnail of an original, e.g.
 * …/commons/a/ab/Bath.jpg → …/commons/thumb/a/ab/Bath.jpg/330px-Bath.jpg.
 * Null for a URL that does not have that form.
 */
export function thumbnailUrl(originalUrl: string, width: number): string | null {
  const m = /^(https:\/\/upload\.wikimedia\.org\/wikipedia\/[^/]+)\/([0-9a-f])\/([0-9a-f]{2})\/([^/?#]+)$/.exec(originalUrl);
  if (!m) return null;
  const [, base, a, ab, file] = m;
  return `${base}/thumb/${a}/${ab}/${file}/${width}px-${file}`;
}

function isUploadUrl(url: string): boolean {
  return url.startsWith("https://upload.wikimedia.org/");
}

function isWikimediaPage(url: string): boolean {
  return /^https:\/\/(commons\.wikimedia\.org|[a-z-]+\.wikipedia\.org)\//.test(url);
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

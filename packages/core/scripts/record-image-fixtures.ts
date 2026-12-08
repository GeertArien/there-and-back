// Records real Wikipedia and Wikimedia Commons answers into
// src/images/fixtures/samples, for the Wikimedia provider's tests. Run it by
// hand when the API's answers may have changed; tests and CI only ever read
// the files it writes.
//
//   pnpm --filter @there-and-back/core images:record-fixtures
//
// It runs the built provider (dist, so `tsup` first; the package script does
// that) with a fetch that saves every answer, so the samples are exactly the
// requests the provider makes, in its order. Answers are trimmed: Commons'
// nearby photos to the first few pages, nothing else (the provider already
// asks only for the fields it reads).
//
// Two "not now" answers cannot be asked for: Wikimedia's edge refusing with
// HTTP 429 and Retry-After, and "search is too busy". Those two were saved
// from live answers on 2026-12-08 (busy-429.json, busy-search.json) and are
// left as they are. A maxlag error can be asked for (maxlag=-1) and is
// recorded each run.
//
// Node's built-in fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is
// set (Node >= 22.21); the package script sets it. Requests go one at a time
// with the provider's own spacing and User-Agent; a run is about 20 requests.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The built package: plain Node cannot load the sources' ".js" imports of
// TypeScript files.
const { WikimediaImages, imagesUserAgent } = (await import(new URL("../dist/index.js", import.meta.url).href)) as {
  WikimediaImages: new (o: Record<string, unknown>) => { find(q: Place): Promise<unknown[]> };
  imagesUserAgent: (version: string) => string;
};

const here = dirname(fileURLToPath(import.meta.url));
const samplesDir = join(here, "..", "src", "images", "fixtures", "samples");

interface Place { name: string; lat: number; lon: number }

// What each sample shows:
// - Bath: the whole path for a town with a good article (search, the
//   article's files, their details);
// - Edinburgh: an article with 90-odd files, whose lead image comes after
//   the first 50 by name;
// - St Ives: two towns of that name; the coordinates pick Cornwall's;
// - Kyoto: a place whose local name is not in Latin script;
// - a holiday cottage near Bath: no article, so Commons photos nearby.
const PLACES: Array<{ slug: string; place: Place }> = [
  { slug: "bath", place: { name: "Bath", lat: 51.38139, lon: -2.3597 } },
  { slug: "edinburgh", place: { name: "Edinburgh", lat: 55.95335, lon: -3.18837 } },
  { slug: "st-ives", place: { name: "St Ives", lat: 50.21491, lon: -5.47951 } },
  { slug: "kyoto", place: { name: "Kyoto", lat: 35.0116, lon: 135.7681 } },
  { slug: "cottage", place: { name: "Holiday cottage", lat: 51.3787, lon: -2.3456 } },
];

/** Commons answers are long (30 files with licence details); a few show every case. */
const COMMONS_PAGES = 8;

function step(url: URL): string {
  const p = url.searchParams;
  if (url.host === "commons.wikimedia.org") return "commons-nearby";
  if (p.get("generator") === "search") return "search";
  if (p.get("generator") === "geosearch") return "articles-nearby";
  if (p.get("prop") === "images") return "files";
  if (p.get("prop") === "imageinfo") return "file-info";
  return "other";
}

function writeJson(name: string, value: unknown) {
  writeFileSync(join(samplesDir, name), JSON.stringify(value, null, 2) + "\n");
  console.log(`  wrote ${name}`);
}

function trim(name: string, body: { query?: { pages?: Array<{ index?: number }> } }) {
  if (name.endsWith("commons-nearby.json") && body.query?.pages) {
    body.query.pages = body.query.pages.sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).slice(0, COMMONS_PAGES);
  }
  return body;
}

async function main() {
  mkdirSync(samplesDir, { recursive: true });
  const userAgent = imagesUserAgent("fixture-recorder");

  for (const { slug, place } of PLACES) {
    console.log(place.name);
    const recording = async (url: string, init?: RequestInit) => {
      const res = await fetch(url, init);
      const text = await res.clone().text();
      if (res.status === 200 && !text.includes('"error"')) {
        const name = `${slug}-${step(new URL(url))}.json`;
        writeJson(name, trim(name, JSON.parse(text) as Parameters<typeof trim>[1]));
      } else {
        console.log(`  HTTP ${res.status}, not saved (the provider retries): ${text.slice(0, 120)}`);
      }
      return res;
    };
    const provider = new WikimediaImages({ userAgent, timeoutMs: 20_000, minIntervalMs: 1_500, fetch: recording });
    const found = (await provider.find(place)) as Array<{ title: string; license: string; thumbUrl: string }>;
    for (const i of found) console.log(`    ${i.title} | ${i.license} | ${i.thumbUrl}`);
  }

  // A real maxlag error: maxlag=-1 always gets one.
  const params = new URLSearchParams({ action: "query", format: "json", formatversion: "2", maxlag: "-1", titles: "Bath" });
  const res = await fetch(`https://en.wikipedia.org/w/api.php?${params}`, { headers: { "User-Agent": userAgent } });
  writeJson("busy-maxlag.json", {
    status: res.status,
    retryAfter: res.headers.get("retry-after"),
    body: JSON.parse(await res.text()) as unknown,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

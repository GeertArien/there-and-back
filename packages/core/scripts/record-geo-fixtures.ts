// Records real geocoding (Nominatim) and routing (OSRM) answers into
// src/geo/fixtures/uk.json, plus a few trimmed raw responses that the parser
// tests use as input. Run it by hand when the fixture needs refreshing; tests
// and CI only ever read the files it writes.
//
//   pnpm --filter @there-and-back/core geo:record-fixtures
//
// With `-- --regions-only` it only adds each place's region and country
// name to the existing fixture (about 40 requests) and leaves the routes as
// they are.
//
// Node's built-in fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set
// (Node >= 22.21); the package script sets it.
//
// Both public services ask for light use: requests are sent one at a time with
// at least ~1.1 s between them, with a descriptive User-Agent and no personal
// data. A full run is roughly 330 requests, about seven minutes.
//
// Env (all optional):
//   NOMINATIM_BASE_URL   default https://nominatim.openstreetmap.org
//   OSRM_BASE_URL        default https://router.project-osrm.org
//   NOMINATIM_USER_AGENT default "there-and-back-dev (fixture recorder)"
//   GEO_NEIGHBOURS       routes from each place to its N nearest, default 6

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// The provider's own reading of OSRM steps, so recorded crossings are what
// the live provider would report. That file has no runtime imports, which is
// what lets plain Node load it here.
import { osrmCrossings, type OsrmStep } from "../src/geo/crossings.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(here, "..", "src", "geo", "fixtures");
const samplesDir = join(fixturesDir, "samples");

const NOMINATIM = (process.env.NOMINATIM_BASE_URL || "https://nominatim.openstreetmap.org").replace(/\/+$/, "");
const OSRM = (process.env.OSRM_BASE_URL || "https://router.project-osrm.org").replace(/\/+$/, "");
const USER_AGENT = process.env.NOMINATIM_USER_AGENT || "there-and-back-dev (fixture recorder)";
const NEIGHBOURS = Number(process.env.GEO_NEIGHBOURS || 6);
const SPACING_MS = 1100;

interface Spot { query: string; country: string; southEast?: boolean; ferry?: boolean }

// The origin plus places for a three-week UK road trip. Queries are written so
// that the first Nominatim answer is the town we mean (St Ives in Cornwall,
// not Cambridgeshire; Windermere the town, not the lake; Durham and Conwy the
// towns, not the county and county borough of the same name).
const ORIGIN: Spot = { query: "Antwerp", country: "be" };
const SPOTS: Spot[] = [
  { query: "Canterbury", country: "gb", southEast: true },
  { query: "Rye, East Sussex", country: "gb", southEast: true },
  { query: "Brighton", country: "gb", southEast: true },
  { query: "Bath", country: "gb" },
  { query: "Wells, Somerset", country: "gb" },
  { query: "Chipping Campden", country: "gb" },
  { query: "Oxford", country: "gb", southEast: true },
  { query: "Cambridge", country: "gb", southEast: true },
  { query: "Norwich", country: "gb", southEast: true },
  { query: "York", country: "gb" },
  { query: "Whitby", country: "gb" },
  { query: "Durham, County Durham", country: "gb" },
  { query: "Alnwick", country: "gb" },
  { query: "Edinburgh", country: "gb" },
  { query: "Pitlochry", country: "gb" },
  { query: "Glencoe village", country: "gb" },
  { query: "Fort William", country: "gb" },
  { query: "Portree", country: "gb" },
  { query: "Keswick", country: "gb" },
  { query: "Windermere town", country: "gb" },
  { query: "Conwy, Conwy", country: "gb" },
  { query: "Betws-y-Coed", country: "gb" },
  { query: "St Davids, Pembrokeshire", country: "gb" },
  { query: "Tenby", country: "gb" },
  { query: "St Ives, Cornwall", country: "gb" },
  { query: "Dartmouth, Devon", country: "gb" },
  { query: "Lyme Regis", country: "gb" },
  { query: "Stratford-upon-Avon", country: "gb" },
  { query: "Ludlow", country: "gb" },
  { query: "Bakewell", country: "gb" },
  // Ferry ports, for legs with a crossing (tests and demos). They get routes
  // to their own nearest places but are left out of everyone else's
  // neighbours, so adding them changes none of the routes above.
  { query: "Oban", country: "gb", ferry: true },
  { query: "Craignure", country: "gb", ferry: true },
  { query: "Portsmouth", country: "gb", ferry: true },
  { query: "Ryde, Isle of Wight", country: "gb", ferry: true },
];

interface Place {
  name: string; label: string; lat: number; lon: number; country?: string; region?: string; countryName?: string;
}
interface LatLon { lat: number; lon: number }

const round5 = (n: number) => Math.round(n * 1e5) / 1e5;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let lastRequest = 0;
async function politeGet(url: string): Promise<{ status: number; text: string }> {
  for (let attempt = 0; ; attempt++) {
    const wait = lastRequest + SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const retryAfter = Number(res.headers.get("retry-after")) || 5 * (attempt + 1);
      console.warn(`  HTTP ${res.status}, retrying in ${retryAfter}s`);
      await sleep(retryAfter * 1000);
      continue;
    }
    return { status: res.status, text };
  }
}

interface NominatimItem {
  lat: string; lon: string; name?: string; display_name: string;
  category?: string; type?: string;
  address?: {
    country_code?: string; country?: string; state?: string; province?: string; region?: string; state_district?: string;
  };
}

// The same reading of an address as the Nominatim provider (src/geo/nominatim.ts).
function regionOf(address: NominatimItem["address"]): string | undefined {
  const value = address?.state ?? address?.province ?? address?.region ?? address?.state_district;
  return value?.trim() || undefined;
}

function toPlace(item: NominatimItem): Place {
  const name = item.name || item.display_name.split(",")[0]!.trim();
  const country = item.address?.country_code?.toUpperCase();
  const region = regionOf(item.address);
  const countryName = item.address?.country?.trim();
  return {
    name,
    label: item.display_name,
    lat: round5(Number(item.lat)),
    lon: round5(Number(item.lon)),
    ...(country ? { country } : {}),
    ...(region ? { region } : {}),
    ...(countryName ? { countryName } : {}),
  };
}

/**
 * `--regions-only`: adds region and countryName to the places of the
 * existing fixture without touching anything else, so the recorded routes
 * (keyed by coordinates) stay exactly as they are. Each query is asked again
 * and a result takes the address of the answer at the same coordinates;
 * one that moved since is asked by reverse lookup at its coordinates.
 */
async function regionsOnly() {
  const path = join(fixturesDir, "uk.json");
  const fixture = JSON.parse(readFileSync(path, "utf8")) as {
    places: Array<{ query: string; country?: string; results: Place[] }>;
  };
  for (const entry of fixture.places) {
    const { status, text } = await politeGet(nominatimUrl(entry.query, (entry.country ?? "").toLowerCase(), 5));
    if (status !== 200) throw new Error(`Nominatim ${status} for ${entry.query}`);
    const fresh = (JSON.parse(text) as NominatimItem[]).map(toPlace);
    for (const result of entry.results) {
      let match = fresh.find((f) => f.lat === result.lat && f.lon === result.lon);
      if (!match) {
        const params = new URLSearchParams({
          lat: String(result.lat), lon: String(result.lon), format: "jsonv2", zoom: "10",
          addressdetails: "1", "accept-language": "en",
        });
        const rev = await politeGet(`${NOMINATIM}/reverse?${params}`);
        const body = JSON.parse(rev.text) as NominatimItem | { error: string };
        match = "error" in body ? undefined : toPlace(body);
      }
      if (match?.region) result.region = match.region;
      if (match?.countryName) result.countryName = match.countryName;
      console.log(`${entry.query}: ${result.label} -> ${result.region ?? "?"}, ${result.countryName ?? "?"}`);
    }
  }
  writeJson(path, fixture);
}

function nominatimUrl(query: string, country: string, limit = 3) {
  const params = new URLSearchParams({
    q: query, format: "jsonv2", limit: String(limit), addressdetails: "1",
    countrycodes: country, "accept-language": "en",
  });
  return `${NOMINATIM}/search?${params}`;
}

function osrmUrl(from: LatLon, to: LatLon) {
  return `${OSRM}/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=simplified&geometries=polyline&steps=true`;
}

interface OsrmBody {
  code: string;
  routes?: Array<{ distance: number; duration: number; geometry?: string; legs?: Array<{ steps?: OsrmStep[] }> }>;
  waypoints?: Array<Record<string, unknown>>;
}

/**
 * A raw OSRM answer cut down for a parser test: no waypoint hints and, per
 * step, only what a step says about itself (no per-step geometry or
 * intersections, which are most of the bytes and which nothing reads).
 */
function trimOsrm(body: OsrmBody): OsrmBody {
  for (const w of body.waypoints ?? []) delete w.hint;
  for (const r of body.routes ?? []) {
    for (const leg of r.legs ?? []) {
      for (const s of (leg.steps ?? []) as Array<Record<string, unknown>>) {
        delete s.intersections;
        delete s.geometry;
      }
    }
  }
  return body;
}

function greatCircleMeters(a: LatLon, b: LatLon) {
  const R = 6_371_008.8;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function writeJson(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

async function main() {
  mkdirSync(samplesDir, { recursive: true });
  const spots = [ORIGIN, ...SPOTS];

  // --- Geocoding --------------------------------------------------------------
  const places: Array<{ query: string; country: string; results: Place[] }> = [];
  for (const spot of spots) {
    const { status, text } = await politeGet(nominatimUrl(spot.query, spot.country));
    if (status !== 200) throw new Error(`Nominatim ${status} for ${spot.query}: ${text.slice(0, 200)}`);
    const items = JSON.parse(text) as NominatimItem[];
    if (items.length === 0) throw new Error(`Nominatim found nothing for ${spot.query}`);
    const first = items[0]!;
    console.log(`geocoded ${spot.query} -> ${first.display_name} (${first.category}/${first.type})`);
    places.push({ query: spot.query, country: spot.country.toUpperCase(), results: items.map(toPlace) });
    if (spot.query === "Canterbury") writeJson(join(samplesDir, "nominatim-search-canterbury.json"), items.slice(0, 2));
  }
  // An empty answer, recorded rather than assumed.
  {
    const { text } = await politeGet(nominatimUrl("Zzyzx Nowhere Upon Nothing", "gb"));
    writeJson(join(samplesDir, "nominatim-search-empty.json"), JSON.parse(text));
  }

  // --- Routing ------------------------------------------------------------------
  const points = places.map((p) => ({ query: p.query, lat: p.results[0]!.lat, lon: p.results[0]!.lon }));
  const origin = points[0]!;
  const uk = points.slice(1);
  const ferryPorts = new Set(uk.filter((_, i) => SPOTS[i]!.ferry));
  const pairs = new Map<string, [LatLon, LatLon]>();
  const addPair = (a: LatLon, b: LatLon) => pairs.set(`${a.lat},${a.lon};${b.lat},${b.lon}`, [a, b]);
  for (const p of uk) {
    const nearest = uk
      .filter((q) => q !== p && (ferryPorts.has(p) || !ferryPorts.has(q)))
      .sort((x, y) => greatCircleMeters(p, x) - greatCircleMeters(p, y))
      .slice(0, NEIGHBOURS);
    for (const q of nearest) { addPair(p, q); addPair(q, p); }
  }
  SPOTS.forEach((spot, i) => {
    if (spot.southEast) { addPair(origin, uk[i]!); addPair(uk[i]!, origin); }
  });
  console.log(`recording ${pairs.size} routes`);

  type Recorded = { distanceMeters: number; durationSeconds: number; geometry: string | null; crossings: ReturnType<typeof osrmCrossings> };
  const routes: Array<{ profile: "driving"; from: LatLon; to: LatLon; result: Recorded | null }> = [];
  let n = 0;
  for (const [from, to] of pairs.values()) {
    const { status, text } = await politeGet(osrmUrl(from, to));
    const body = JSON.parse(text) as OsrmBody;
    let result: Recorded | null = null;
    if (body.code === "Ok" && body.routes?.[0]) {
      const r = body.routes[0];
      result = { distanceMeters: r.distance, durationSeconds: r.duration, geometry: r.geometry ?? null, crossings: osrmCrossings(r.legs) };
    } else if (body.code !== "NoRoute" && body.code !== "NoSegment") {
      throw new Error(`OSRM ${status} ${body.code} for ${JSON.stringify([from, to])}`);
    }
    routes.push({ profile: "driving", from: { lat: from.lat, lon: from.lon }, to: { lat: to.lat, lon: to.lon }, result });
    n++;
    if (n % 25 === 0) console.log(`  ${n}/${pairs.size}`);
  }
  const crossing = routes.filter((r) => r.result?.crossings?.length);
  console.log(`${crossing.length} routes have crossings`);

  // Raw OSRM answers for the parser tests: all driving, the Channel Tunnel,
  // a ferry, two ferries in one leg, and a real NoRoute.
  {
    const at = (query: string) => points.find((p) => p.query === query)!;
    const samples: Array<[string, LatLon, LatLon]> = [
      ["osrm-route-york-edinburgh.json", at("York"), at("Edinburgh")],
      ["osrm-route-antwerp-canterbury.json", at("Antwerp"), at("Canterbury")],
      ["osrm-route-portsmouth-ryde.json", at("Portsmouth"), at("Ryde, Isle of Wight")],
      ["osrm-route-oban-craignure.json", at("Oban"), at("Craignure")],
    ];
    for (const [file, from, to] of samples) {
      const ok = await politeGet(osrmUrl(from, to));
      writeJson(join(samplesDir, file), trimOsrm(JSON.parse(ok.text) as OsrmBody));
    }
    // Hawaii to California: no road connects them, so OSRM answers NoRoute.
    const none = await politeGet(osrmUrl({ lat: 19.6, lon: -155.5 }, { lat: 34.0, lon: -118.2 }));
    writeJson(join(samplesDir, "osrm-no-route.json"), { status: none.status, body: JSON.parse(none.text) });
  }

  writeJson(join(fixturesDir, "uk.json"), {
    description:
      "Recorded geocoding (Nominatim) and driving routes with their crossings (OSRM demo server, steps) for the origin Antwerp, UK road-trip places and a few ferry ports. Written by scripts/record-geo-fixtures.ts; do not edit by hand.",
    recordedAt: new Date().toISOString(),
    sources: { geocoding: NOMINATIM, routing: OSRM },
    attribution: "Data © OpenStreetMap contributors, ODbL 1.0. https://osm.org/copyright",
    places,
    routes,
  });
  console.log(`wrote ${places.length} places and ${routes.length} routes`);
}

(process.argv.includes("--regions-only") ? regionsOnly() : main()).catch((err) => {
  console.error(err);
  process.exit(1);
});

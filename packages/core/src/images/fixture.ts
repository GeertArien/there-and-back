import { greatCircleMeters } from "../geo/math.js";
import { MAX_PLACE_IMAGES, type PlaceImage, type PlaceImageProvider, type PlaceImageQuery } from "./types.js";

// Fixed answers for tests, CI, the browser tests and the demo, so none of
// them touches the network (IMAGES_PROVIDER=fixture). The pictures are small
// generated SVG data URLs (a coloured card with the subject's name), not
// photos: Wikimedia could not be reached when this was written, so nothing
// here is a recorded answer. Each place answers by its name (or another name
// it goes by) and only near its real coordinates, as the live provider's
// article search does; any other place has no pictures.

interface FixturePlace {
  names: string[];
  lat: number;
  lon: number;
  /** What the pictures show, best first. */
  subjects: string[];
}

/** The UK road-trip places of the geo fixture and the scripted demo, plus a few to test with. */
const PLACES: FixturePlace[] = [
  { names: ["Bath"], lat: 51.38139, lon: -2.3597, subjects: ["Roman Baths", "Bath Abbey", "Royal Crescent", "Pulteney Bridge"] },
  { names: ["Canterbury"], lat: 51.28003, lon: 1.08025, subjects: ["Canterbury Cathedral", "River Stour", "Westgate Towers"] },
  { names: ["Rye"], lat: 50.95119, lon: 0.73277, subjects: ["Mermaid Street", "Ypres Tower"] },
  { names: ["Brighton"], lat: 50.82146, lon: -0.14006, subjects: ["Brighton Palace Pier", "Royal Pavilion", "The Lanes"] },
  { names: ["Wells"], lat: 51.20945, lon: -2.64512, subjects: ["Wells Cathedral", "Vicars' Close"] },
  { names: ["Chipping Campden"], lat: 52.04967, lon: -1.78139, subjects: ["High Street", "Market Hall"] },
  { names: ["Oxford"], lat: 51.75201, lon: -1.25785, subjects: ["Radcliffe Camera", "Christ Church", "Bridge of Sighs"] },
  { names: ["Cambridge"], lat: 52.19758, lon: 0.13915, subjects: ["King's College Chapel", "Punting on the Cam"] },
  { names: ["York"], lat: 53.96566, lon: -1.07431, subjects: ["York Minster", "The Shambles", "City walls"] },
  { names: ["Whitby"], lat: 54.48662, lon: -0.61359, subjects: ["Whitby Abbey", "Whitby harbour"] },
  { names: ["Durham"], lat: 54.77701, lon: -1.57562, subjects: ["Durham Cathedral", "Durham Castle"] },
  { names: ["Alnwick"], lat: 55.41334, lon: -1.70724, subjects: ["Alnwick Castle", "Barter Books"] },
  { names: ["Edinburgh", "City of Edinburgh"], lat: 55.95335, lon: -3.18837, subjects: ["Edinburgh Castle", "Royal Mile", "Arthur's Seat", "Calton Hill"] },
  { names: ["Pitlochry"], lat: 56.70362, lon: -3.73551, subjects: ["Pitlochry Dam", "River Tummel"] },
  { names: ["Glencoe", "Glen Coe"], lat: 56.68276, lon: -5.10146, subjects: ["Glen Coe", "Buachaille Etive Mòr"] },
  { names: ["Fort William"], lat: 56.81783, lon: -5.11095, subjects: ["Ben Nevis", "Glenfinnan Viaduct"] },
  { names: ["Portree"], lat: 57.41305, lon: -6.19445, subjects: ["Portree harbour", "Old Man of Storr"] },
  { names: ["Keswick"], lat: 54.60098, lon: -3.13758, subjects: ["Derwentwater", "Castlerigg stone circle"] },
  { names: ["Windermere"], lat: 54.37948, lon: -2.9062, subjects: ["Lake Windermere", "Orrest Head"] },
  { names: ["Conwy"], lat: 53.28118, lon: -3.8287, subjects: ["Conwy Castle", "Conwy town walls"] },
  { names: ["Betws-y-Coed"], lat: 53.09424, lon: -3.82513, subjects: ["Swallow Falls", "Pont-y-Pair"] },
  { names: ["St Davids"], lat: 51.88106, lon: -5.26585, subjects: ["St Davids Cathedral", "Bishop's Palace"] },
  { names: ["Tenby"], lat: 51.67261, lon: -4.70504, subjects: ["Tenby harbour", "Castle Beach"] },
  { names: ["St Ives", "St. Ives"], lat: 50.21491, lon: -5.47951, subjects: ["Porthmeor Beach", "St Ives harbour", "Tate St Ives"] },
  { names: ["Dartmouth"], lat: 50.35148, lon: -3.58384, subjects: ["Dartmouth Castle", "River Dart"] },
  { names: ["Lyme Regis"], lat: 50.72529, lon: -2.93456, subjects: ["The Cobb", "Jurassic Coast"] },
  { names: ["Stratford-upon-Avon"], lat: 52.19278, lon: -1.70634, subjects: ["Shakespeare's Birthplace", "Royal Shakespeare Theatre"] },
  { names: ["Ludlow"], lat: 52.36799, lon: -2.71931, subjects: ["Ludlow Castle", "Broad Street"] },
  { names: ["Bakewell"], lat: 53.21484, lon: -1.67586, subjects: ["Bakewell bridge", "Chatsworth House"] },
  { names: ["Oban"], lat: 56.41202, lon: -5.47237, subjects: ["McCaig's Tower", "Oban bay"] },
  { names: ["Portsmouth"], lat: 50.80003, lon: -1.0906, subjects: ["Spinnaker Tower", "HMS Victory"] },
];

/** As far as the live provider accepts an article from the place. */
const RADIUS_M = 25_000;

const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** A small SVG card as a data URL: different colour per subject, its name in the middle. */
export function fixtureImageUrl(subject: string, width: number, height: number): string {
  let hash = 0;
  for (const ch of subject) hash = (hash * 31 + ch.codePointAt(0)!) % 360;
  const label = subject.replace(/[<>&'"]/g, "");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="100%" height="100%" fill="hsl(${hash},45%,45%)"/>` +
    `<text x="50%" y="50%" font-family="sans-serif" font-size="${Math.round(height / 10)}" fill="#fff" text-anchor="middle" dominant-baseline="middle">${label}</text>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function images(subjects: string[]): PlaceImage[] {
  return subjects.slice(0, MAX_PLACE_IMAGES).map((subject, i) => {
    const slug = subject.replace(/[^A-Za-z0-9]+/g, "_");
    return {
      url: fixtureImageUrl(subject, 1280, 853),
      thumbUrl: fixtureImageUrl(subject, 330, 220),
      width: 1280,
      height: 853,
      title: subject,
      credit: `Fixture photographer ${i + 1}`,
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
      // A reserved name (RFC 2606), so no one mistakes it for a real file page.
      sourcePageUrl: `https://fixture-images.invalid/${slug}`,
    };
  });
}

export class FixtureImages implements PlaceImageProvider {
  readonly id = "fixture";
  readonly version = 1;
  /** Every query, for tests that check whether a lookup happened. */
  readonly queries: PlaceImageQuery[] = [];

  async find(q: PlaceImageQuery): Promise<PlaceImage[]> {
    this.queries.push(q);
    const name = normal(q.name);
    const place = PLACES.find(
      (p) => p.names.some((n) => normal(n) === name) && greatCircleMeters(p, q) <= RADIUS_M,
    );
    return place ? images(place.subjects) : [];
  }
}

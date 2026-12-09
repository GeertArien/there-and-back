// How the Places list is ordered and grouped (decision 57). By region, the
// list reads like a map of the trip: "Wales", "Scotland", each with its
// places, most stars first. When the trip crosses a border the country is
// said next to each region, so "Limburg" in Belgium and in the Netherlands
// stay apart. By stars it is one flat list, the must-sees on top.

export type PlacesView = "region" | "stars";

/** What grouping needs of a place. */
export interface GroupablePlace {
  id: string;
  name: string;
  stars: number;
  region: string;
  country: string;
  /** Used as a connection's port, station or airport (decision 58). */
  usedAsPort?: boolean;
  usedIn?: ReadonlyArray<{ as?: string }>;
}

/** The heading of the places that are only ever a connection's end. */
export const PORTS = "Ports and stations";

/**
 * A place that is only a connection's terminal, station or airport, never a
 * stop (decision 58): it is listed apart, after the places to visit, so the
 * ferry terminals do not clutter them.
 */
export function isPortOnly(place: Pick<GroupablePlace, "usedAsPort" | "usedIn">): boolean {
  return Boolean(place.usedAsPort) && (place.usedIn ?? []).every((u) => u.as === "port");
}

export interface PlaceGroup<T> {
  /** Stable across renders: the country and region it stands for. */
  key: string;
  /** The heading; null for a list without headings. */
  title: string | null;
  /** The country after the region's name, only when the trip spans several. */
  country: string | null;
  places: T[];
}

/** Most stars first, then by name, as people read names (accents and case aside). */
export function byStarsThenName<T extends GroupablePlace>(a: T, b: T): number {
  return b.stars - a.stars || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id);
}

const byText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

/** The countries the places are in, without the unknown. */
export function countriesOf(places: GroupablePlace[]): string[] {
  return [...new Set(places.map((p) => p.country.trim()).filter(Boolean))].sort(byText);
}

/** Whether "By region" says anything: some place has a region, or the places are in more than one country. */
export function canGroup(places: GroupablePlace[]): boolean {
  return places.some((p) => p.region.trim()) || countriesOf(places).length > 1;
}

/** The last group: places the lookup has not placed (yet). */
export const ELSEWHERE = "Elsewhere";

/**
 * The places as the list shows them. By stars, or when nothing has a region
 * and everything is in one country: one group without a heading. By
 * region: a group per region (per country and region when there are several
 * countries; a place in a known country without a region goes under the
 * country's name), regions in alphabetical order within their country, and
 * the places nobody could place last, under "Elsewhere".
 */
export function groupPlaces<T extends GroupablePlace>(all: T[], view: PlacesView): PlaceGroup<T>[] {
  // Ports and stations last, under their own heading, in either view.
  const ports = all.filter((p) => isPortOnly(p));
  const places = ports.length ? all.filter((p) => !isPortOnly(p)) : all;
  const groups = groupVisits(places, view);
  return ports.length ? [...groups, { key: "ports", title: PORTS, country: null, places: [...ports].sort(byStarsThenName) }] : groups;
}

/** Whether "By region" says anything for the places to visit (ports and stations aside). */
export function canGroupVisits(places: GroupablePlace[]): boolean {
  return canGroup(places.filter((p) => !isPortOnly(p)));
}

function groupVisits<T extends GroupablePlace>(places: T[], view: PlacesView): PlaceGroup<T>[] {
  if (view === "stars" || !canGroup(places)) {
    return places.length ? [{ key: "all", title: null, country: null, places: [...places].sort(byStarsThenName) }] : [];
  }
  const several = countriesOf(places).length > 1;
  const groups = new Map<string, PlaceGroup<T> & { sortCountry: string; sortRegion: string }>();
  for (const place of places) {
    const region = place.region.trim();
    const country = several ? place.country.trim() : "";
    const key = region || country ? `${country}\u0000${region}` : ELSEWHERE;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        title: region || country || ELSEWHERE,
        country: region && country ? country : null,
        places: [],
        sortCountry: country,
        sortRegion: region,
      };
      groups.set(key, group);
    }
    group.places.push(place);
  }
  return [...groups.values()]
    .sort((a, b) => {
      // Elsewhere last; then by country (unknown countries after the known), then the
      // country's regions, with its places without a region after them.
      if (a.key === ELSEWHERE || b.key === ELSEWHERE) return a.key === ELSEWHERE ? 1 : -1;
      if (a.sortCountry !== b.sortCountry) {
        if (!a.sortCountry || !b.sortCountry) return a.sortCountry ? -1 : 1;
        return byText(a.sortCountry, b.sortCountry);
      }
      if (!a.sortRegion || !b.sortRegion) return a.sortRegion ? -1 : 1;
      return byText(a.sortRegion, b.sortRegion);
    })
    .map(({ key, title, country, places: list }) => ({ key, title, country, places: list.sort(byStarsThenName) }));
}

// --- Remembered per device -------------------------------------------------------

export const PLACES_VIEW_KEY = "there-and-back.places-view";

/** The part of `localStorage` used here, so tests can pass a fake. */
export interface ViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const browserStorage = (): ViewStorage | null => (typeof window === "undefined" ? null : window.localStorage);

/** The view chosen last on this device; by region until one is chosen. */
export function readPlacesView(storage: ViewStorage | null = browserStorage()): PlacesView {
  try {
    return storage?.getItem(PLACES_VIEW_KEY) === "stars" ? "stars" : "region";
  } catch {
    // Private mode or blocked storage: the default, as on a new device.
    return "region";
  }
}

export function writePlacesView(view: PlacesView, storage: ViewStorage | null = browserStorage()): void {
  try {
    storage?.setItem(PLACES_VIEW_KEY, view);
  } catch {
    // Remembered for this page only.
  }
}

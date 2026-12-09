import { describe, expect, it } from "vitest";
import { ELSEWHERE, PLACES_VIEW_KEY, PORTS, canGroup, canGroupVisits, groupPlaces, isPortOnly, readPlacesView, writePlacesView, type GroupablePlace } from "./place-groups";

const p = (name: string, region: string, country: string, stars = 0): GroupablePlace => ({ id: name, name, stars, region, country });
const shape = (groups: ReturnType<typeof groupPlaces>) => groups.map((g) => [g.title, g.country, g.places.map((x) => x.name)]);

describe("grouping the Places list", () => {
  it("one country: a heading per region, alphabetical, the places by stars then name, unplaced ones last", () => {
    const groups = groupPlaces(
      [
        p("Tenby", "Wales", "United Kingdom", 1),
        p("Oban", "Scotland", "United Kingdom"),
        p("Conwy", "Wales", "United Kingdom", 3),
        p("Somewhere", "", ""),
        p("Betws-y-Coed", "Wales", "United Kingdom", 1),
        p("Ãberdeen", "Scotland", "United Kingdom"),
      ],
      "region",
    );
    expect(shape(groups)).toEqual([
      ["Scotland", null, ["Ãberdeen", "Oban"]],
      ["Wales", null, ["Conwy", "Betws-y-Coed", "Tenby"]],
      [ELSEWHERE, null, ["Somewhere"]],
    ]);
  });

  it("two countries: the country after each region, regions within their country, a country's unplaced places under its name", () => {
    const groups = groupPlaces(
      [
        p("Bruges", "West Flanders", "Belgium", 2),
        p("Maastricht", "Limburg", "Netherlands"),
        p("Hasselt", "Limburg", "Belgium"),
        p("Ghent", "East Flanders", "Belgium"),
        p("Utrecht", "", "Netherlands"),
        p("Nowhere", "", ""),
      ],
      "region",
    );
    expect(shape(groups)).toEqual([
      ["East Flanders", "Belgium", ["Ghent"]],
      ["Limburg", "Belgium", ["Hasselt"]],
      ["West Flanders", "Belgium", ["Bruges"]],
      ["Limburg", "Netherlands", ["Maastricht"]],
      ["Netherlands", null, ["Utrecht"]],
      [ELSEWHERE, null, ["Nowhere"]],
    ]);
    // Keys tell the two Limburgs apart.
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
  });

  it("no regions in one country: one list without a heading, and no grouping to choose", () => {
    const places = [p("Bath", "", "United Kingdom"), p("Wells", "", "United Kingdom", 2), p("Rye", "", "")];
    expect(canGroup(places)).toBe(false);
    expect(shape(groupPlaces(places, "region"))).toEqual([[null, null, ["Wells", "Bath", "Rye"]]]);
  });

  it("no regions but two countries: grouped by country", () => {
    const places = [p("Bath", "", "United Kingdom"), p("Bruges", "", "Belgium")];
    expect(canGroup(places)).toBe(true);
    expect(shape(groupPlaces(places, "region"))).toEqual([
      ["Belgium", null, ["Bruges"]],
      ["United Kingdom", null, ["Bath"]],
    ]);
  });

  it("by stars: one flat list, 3 stars first, then by name", () => {
    const places = [p("Tenby", "Wales", "UK", 1), p("Oban", "Scotland", "UK", 3), p("Conwy", "Wales", "UK"), p("Bath", "England", "UK", 1)];
    expect(shape(groupPlaces(places, "stars"))).toEqual([[null, null, ["Oban", "Bath", "Tenby", "Conwy"]]]);
    expect(groupPlaces([], "stars")).toEqual([]);
    expect(groupPlaces([], "region")).toEqual([]);
  });
});

describe("the view, remembered per device", () => {
  const memory = () => {
    const values = new Map<string, string>();
    return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v), values };
  };

  it("is by region until by stars is chosen, and stays so", () => {
    const storage = memory();
    expect(readPlacesView(storage)).toBe("region");
    writePlacesView("stars", storage);
    expect(storage.values.get(PLACES_VIEW_KEY)).toBe("stars");
    expect(readPlacesView(storage)).toBe("stars");
    writePlacesView("region", storage);
    expect(readPlacesView(storage)).toBe("region");
  });

  it("falls back to by region when storage is unknown or blocked", () => {
    expect(readPlacesView({ getItem: () => "sideways", setItem: () => {} })).toBe("region");
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readPlacesView(blocked)).toBe("region");
    expect(() => writePlacesView("stars", blocked)).not.toThrow();
    expect(readPlacesView(null)).toBe("region");
  });
});

describe("ports and stations in the Places list", () => {
  const port = (name: string, region: string, country: string): GroupablePlace => ({
    ...p(name, region, country),
    usedAsPort: true,
    usedIn: [{ as: "port" }],
  });
  const places = [
    p("York", "England", "United Kingdom", 2),
    port("IJmuiden ferry terminal", "North Holland", "Netherlands"),
    p("Edinburgh", "Scotland", "United Kingdom", 3),
    port("Hull ferry terminal", "England", "United Kingdom"),
  ];

  it("lists places that are only a connection's end under their own heading, last, in both views", () => {
    expect(shape(groupPlaces(places, "region"))).toEqual([
      ["England", null, ["York"]],
      ["Scotland", null, ["Edinburgh"]],
      [PORTS, null, ["Hull ferry terminal", "IJmuiden ferry terminal"]],
    ]);
    expect(shape(groupPlaces(places, "stars"))).toEqual([
      [null, null, ["Edinburgh", "York"]],
      [PORTS, null, ["Hull ferry terminal", "IJmuiden ferry terminal"]],
    ]);
  });

  it("keeps a port that is also a stop among the places to visit", () => {
    const both = { ...port("Newcastle upon Tyne", "England", "United Kingdom"), usedIn: [{ as: "port" }, { as: "stop" }] };
    expect(isPortOnly(both)).toBe(false);
    expect(groupPlaces([both], "region")[0]!.title).toBe("England");
  });

  it("does not let a port in another country add countries to the headings", () => {
    // Only the ports are in the Netherlands: the regions stay without a country.
    expect(canGroupVisits(places)).toBe(true);
    expect(groupPlaces(places, "region")[0]!.country).toBeNull();
  });
});

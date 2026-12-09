// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/queries/keys";
import { PLACES_VIEW_KEY } from "@/lib/place-groups";
import { ferryItinerary, place } from "@/lib/testing/fixtures";
import type { PlaceSummary } from "@/lib/types";
import { countsText, PlacesSection, usedInText } from "./PlacesSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  window.localStorage.removeItem(PLACES_VIEW_KEY);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function mount(places: PlaceSummary[]) {
  const client = createQueryClient();
  // As loaded: the list shows without a request.
  client.setQueryData(queryKeys.places("t1"), places);
  client.setQueryDefaults(queryKeys.places("t1"), { staleTime: Infinity });
  // The itineraries say which mode a port's connection has.
  client.setQueryData(queryKeys.itineraries("t1"), [ferryItinerary()]);
  client.setQueryDefaults(queryKeys.itineraries("t1"), { staleTime: Infinity });
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/trips/t1/route/places"]}>
          <Routes>
            <Route path="/trips/:tripId/route/places" element={<PlacesSection />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

const summary = (extra: Partial<PlaceSummary>): PlaceSummary => {
  const { ideas: _ideas, comments: _comments, images: _images, hiddenImages: _hidden, coverImageUrl: _cover, ...rest } = place(extra);
  return rest;
};

const rows = () => [...container.querySelectorAll('[aria-label="Places of the trip"] li[aria-label]')];
const names = () => rows().map((li) => li.getAttribute("aria-label"));
const headings = () => [...container.querySelectorAll("h3")].map((h) => h.textContent);
const checked = (li: Element) => li.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("aria-label") ?? null;
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label)!;

describe("the Places list", () => {
  it("lists the places, each with its stars, where it is used and quiet counts", () => {
    mount([
      summary({ id: "p1", name: "Bath", stars: 2 }),
      summary({ id: "p2", name: "Whitby", ideasCount: 0, commentsCount: 0, usedIn: [] }),
    ]);
    const [bath, whitby] = rows();
    expect(names()).toEqual(["Bath", "Whitby"]);
    expect(bath!.querySelector("a")!.getAttribute("href")).toBe("/trips/t1/route/places/p1");
    expect(bath!.textContent).toContain("In “Slow South” and “West Country”");
    expect(bath!.textContent).toContain("1 idea · 1 comment");
    expect(checked(bath!)).toBe("2 stars: want to");
    // An unused place stays listed, without counts it does not have.
    expect(whitby!.textContent).toBe("WhitbyNot used in an itinerary");
    expect(checked(whitby!)).toBeNull();
    expect(container.textContent).toContain("3 stars: must see · 2: want to · 1: maybe");
    expect(container.textContent).toContain("Add a place");
  });

  it("groups by region, most stars first in each group, the places without a region last", () => {
    mount([
      summary({ id: "p1", name: "Tenby", region: "Wales", stars: 1 }),
      summary({ id: "p2", name: "Conwy", region: "Wales", stars: 3 }),
      summary({ id: "p3", name: "Oban", region: "Scotland" }),
      summary({ id: "p4", name: "Bath", region: "", country: "" }),
      summary({ id: "p5", name: "Betws-y-Coed", region: "Wales", stars: 1 }),
    ]);
    // One country: the regions alone, without the country after them.
    expect(headings()).toEqual(["Scotland", "Wales", "Elsewhere"]);
    expect(names()).toEqual(["Oban", "Conwy", "Betws-y-Coed", "Tenby", "Bath"]);
    expect(container.querySelector('ul[aria-label="Places in Wales"]')!.children).toHaveLength(3);
  });

  it("by stars: one list, the must-sees first; the choice is remembered on this device", () => {
    mount([
      summary({ id: "p1", name: "Tenby", region: "Wales", stars: 1 }),
      summary({ id: "p2", name: "Oban", region: "Scotland", stars: 3 }),
      summary({ id: "p3", name: "Conwy", region: "Wales" }),
    ]);
    expect(button("By region").getAttribute("aria-pressed")).toBe("true");
    act(() => button("By stars").click());
    expect(headings()).toEqual([]);
    expect(names()).toEqual(["Oban", "Tenby", "Conwy"]);
    expect(window.localStorage.getItem(PLACES_VIEW_KEY)).toBe("stars");

    // Back later: still by stars.
    act(() => root.unmount());
    root = createRoot(container);
    mount([summary({ id: "p1", name: "Tenby", region: "Wales", stars: 1 })]);
    expect(button("By stars").getAttribute("aria-pressed")).toBe("true");
  });

  it("without regions in one country there is nothing to group: no headings and no choice", () => {
    mount([summary({ id: "p1", name: "Bath", region: "" }), summary({ id: "p2", name: "Wells", region: "", stars: 1 })]);
    expect(headings()).toEqual([]);
    expect(names()).toEqual(["Wells", "Bath"]);
    expect(container.textContent).not.toContain("By region");
  });

  it("shows each place's cover as a small picture, keeping the room for those without", () => {
    const image = { url: "https://x/l.jpg", thumbUrl: "https://x/t.jpg", width: 1280, height: 853, credit: "Ann", license: "CC BY 4.0", sourcePageUrl: "https://x/p" };
    mount([summary({ id: "p1", name: "Bath", image }), summary({ id: "p2", name: "Wells" })]);
    const [bath, wells] = rows();
    const img = bath!.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("https://x/t.jpg");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(wells!.querySelector("img")).toBeNull();
  });

  it("says what the list is for while it is empty", () => {
    mount([]);
    expect(container.textContent).toContain("No places yet.");
  });

  it("says where a place is used in one short line", () => {
    const use = (n: number) => ({ as: "stop" as const, itineraryId: `i${n}`, itineraryName: `Route ${n}`, stopId: `s${n}`, nights: 2 });
    expect(usedInText({ usedIn: [] })).toBe("Not used in an itinerary");
    expect(usedInText({ usedIn: [use(1), { ...use(1), stopId: "again" }] })).toBe("In “Route 1”");
    expect(usedInText({ usedIn: [use(1), use(2), use(3), use(4)] })).toBe("In “Route 1”, “Route 2” and 2 more");
    expect(countsText({ ideasCount: 2, commentsCount: 0 })).toBe("2 ideas");
    expect(countsText({ ideasCount: 0, commentsCount: 0 })).toBe("");
  });
});

describe("ports and stations in the Places list", () => {
  const port = (id: string, name: string, region: string) =>
    summary({
      id,
      name,
      region,
      usedAsPort: true,
      ideasCount: 0,
      commentsCount: 0,
      usedIn: [{ as: "port", itineraryId: "i1", itineraryName: "By ferry", connectionId: "c1", connectionName: "DFDS IJmuiden – Newcastle", end: "from" }],
    });

  it("lists places that are only a connection's end last, under their own heading, said as a port", () => {
    mount([port("p-ijmuiden", "IJmuiden ferry terminal", "North Holland"), summary({ id: "p1", name: "York", region: "England", stars: 2 })]);
    expect(headings()).toEqual(["England", "Ports and stations"]);
    expect(names()).toEqual(["York", "IJmuiden ferry terminal"]);
    expect(rows()[1]!.textContent).toContain("Ferry port for DFDS IJmuiden – Newcastle in “By ferry”");
    // Its stars can still be given.
    expect(rows()[1]!.querySelectorAll('[role="radio"]')).toHaveLength(3);
  });

  it("keeps them last in the stars view too", () => {
    mount([port("p-ijmuiden", "IJmuiden ferry terminal", "North Holland"), summary({ id: "p1", name: "York", region: "England" })]);
    act(() => button("By stars").click());
    expect(names()).toEqual(["York", "IJmuiden ferry terminal"]);
    expect(headings()).toEqual(["Ports and stations"]);
  });
});

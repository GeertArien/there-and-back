// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/queries/keys";
import { place } from "@/lib/testing/fixtures";
import type { PlaceSummary } from "@/lib/types";
import { countsText, PlacesSection, usedInText } from "./PlacesSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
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
  const { ideas: _ideas, comments: _comments, ...rest } = place(extra);
  return rest;
};

describe("the Places list", () => {
  it("lists the places in the server's order, each with its star, where it is used and quiet counts", () => {
    mount([
      summary({ id: "p1", name: "Bath", starred: true }),
      summary({ id: "p2", name: "Whitby", ideasCount: 0, commentsCount: 0, usedIn: [] }),
    ]);
    const rows = [...container.querySelectorAll('[aria-label="Places of the trip"] > li')];
    expect(rows.map((li) => li.getAttribute("aria-label"))).toEqual(["Bath", "Whitby"]);
    expect(rows[0]!.querySelector("a")!.getAttribute("href")).toBe("/trips/t1/route/places/p1");
    expect(rows[0]!.textContent).toContain("In “Slow South” and “West Country”");
    expect(rows[0]!.textContent).toContain("1 idea · 1 comment");
    expect(rows[0]!.querySelector('button[aria-label="Star Bath"]')!.getAttribute("aria-pressed")).toBe("true");
    // An unused place stays listed, without counts it does not have.
    expect(rows[1]!.textContent).toBe("WhitbyNot used in an itinerary");
    expect(rows[1]!.querySelector('button[aria-label="Star Whitby"]')!.getAttribute("aria-pressed")).toBe("false");
    expect(container.textContent).toContain("Add a place");
  });

  it("says what the list is for while it is empty", () => {
    mount([]);
    expect(container.textContent).toContain("No places yet.");
  });

  it("says where a place is used in one short line", () => {
    const use = (n: number) => ({ itineraryId: `i${n}`, itineraryName: `Route ${n}`, stopId: `s${n}`, nights: 2 });
    expect(usedInText({ usedIn: [] })).toBe("Not used in an itinerary");
    expect(usedInText({ usedIn: [use(1), { ...use(1), stopId: "again" }] })).toBe("In “Route 1”");
    expect(usedInText({ usedIn: [use(1), use(2), use(3), use(4)] })).toBe("In “Route 1”, “Route 2” and 2 more");
    expect(countsText({ ideasCount: 2, commentsCount: 0 })).toBe("2 ideas");
    expect(countsText({ ideasCount: 0, commentsCount: 0 })).toBe("");
  });
});

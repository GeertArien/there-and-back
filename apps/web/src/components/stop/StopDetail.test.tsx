// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { shortDate } from "@/lib/format";
import { itinerary, stop } from "@/lib/testing/fixtures";
import type { ItineraryView } from "@/lib/types";
import { StopDetail } from "./StopDetail";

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

function withIdeas(): ItineraryView {
  const it = itinerary();
  it.stops[1] = stop("s2", "Bath", 3, {
    position: 1,
    arrivalDate: "2027-07-05",
    departureDate: "2027-07-08",
    description: "Roman baths and Georgian crescents.",
    ideas: [
      { id: "d1", title: "Roman Baths", note: "Go at opening time.", link: "https://www.romanbaths.co.uk/visit", bookAhead: true, position: 0 },
      { id: "d2", title: "Royal Crescent walk", note: "", link: null, bookAhead: false, position: 1 },
    ],
  });
  it.summary = {
    ...it.summary,
    bookAhead: [
      { stopId: "s2", placeId: "p-s2", placeName: "Bath", ideaId: "d1", title: "Roman Baths", link: "https://www.romanbaths.co.uk/visit" },
      { stopId: "s1", placeId: "p-s1", placeName: "Canterbury", ideaId: "d3", title: "Cathedral rooftop tour", link: null },
    ],
  };
  return it;
}

function mount(it: ItineraryView, stopId: string) {
  const s = it.stops.find((x) => x.id === stopId)!;
  act(() =>
    root.render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <StopDetail tripId="t1" itinerary={it} stop={s} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

const text = () => container.textContent!.replace(/\s+/g, " ");

describe("the stop detail", () => {
  it("shows the place, its itinerary, nights and dates, and its description", () => {
    mount(withIdeas(), "s2");
    expect(container.querySelector("h2")!.textContent).toBe("Bath");
    expect(text()).toContain("In “Slow South” · 3 nights");
    expect(text()).toContain(`${shortDate("2027-07-05")} to ${shortDate("2027-07-08")}`);
    expect(text()).toContain("Roman baths and Georgian crescents.");
    expect(container.querySelector('[aria-label="Description"]')).not.toBeNull();
    expect(text()).toContain("Edit name and description");
    expect(text()).not.toMatch(/reason/i);
    expect(container.querySelector('[aria-label="Map of Bath."]')).not.toBeNull();
  });

  it("shows the ideas: title, note, the link's site opening in a new tab, and book ahead as plain text", () => {
    mount(withIdeas(), "s2");
    const ideas = container.querySelector('[aria-label="Ideas for Bath"]')!;
    const items = [...ideas.querySelectorAll(":scope > li")].map((li) => li.getAttribute("aria-label"));
    expect(items).toEqual(["Roman Baths", "Royal Crescent walk"]);
    const roman = ideas.querySelector('[aria-label="Roman Baths"]')!;
    expect(roman.textContent).toContain("Go at opening time.");
    expect(roman.textContent).toContain("Book ahead");
    const link = roman.querySelector("a")!;
    expect(link.textContent).toContain("romanbaths.co.uk");
    expect(link.getAttribute("href")).toBe("https://www.romanbaths.co.uk/visit");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(ideas.querySelector('[aria-label="Royal Crescent walk"]')!.textContent).not.toContain("Book ahead");
    expect(container.querySelector('[aria-label="Actions for Roman Baths"]')).not.toBeNull();
  });

  it("lists everything to book ahead in the itinerary, by stop in route order, linking to the other stops", () => {
    mount(withIdeas(), "s2");
    const list = container.querySelector('[aria-label="To book ahead in Slow South"]')!;
    const groups = [...list.querySelectorAll("h4")].map((h) => h.textContent);
    expect(groups).toEqual(["Canterbury", "Bath(this stop)"]);
    expect(list.querySelector("h4 a")!.getAttribute("href")).toBe("/trips/t1/route/stops/s1");
    expect(list.textContent).toContain("Cathedral rooftop tour");
  });

  it("opens the idea form with Add an idea; the title is required", () => {
    mount(withIdeas(), "s1");
    expect(text()).toContain("No ideas yet");
    const add = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Add an idea"))!;
    act(() => add.click());
    const form = container.querySelector('form[aria-label="New idea"]') as HTMLFormElement;
    expect(form).not.toBeNull();
    act(() => form.requestSubmit());
    expect(form.textContent).toContain("Give the idea a title.");
  });
});

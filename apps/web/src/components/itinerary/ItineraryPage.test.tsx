// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { shortDate, shortRange } from "@/lib/format";
import { itinerary, trip } from "@/lib/testing/fixtures";
import type { ItineraryView, TripDetail } from "@/lib/types";
import { ItineraryPage } from "./ItineraryPage";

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

const PATH = "/trips/t1/route/itineraries/i1";

function mount(it: ItineraryView, options: { edit?: boolean; trip?: TripDetail } = {}) {
  const t = options.trip ?? trip();
  act(() =>
    root.render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[{ pathname: PATH, state: options.edit ? { edit: true } : null }]}>
          <Routes>
            <Route path="/trips/:tripId/route/itineraries/:itineraryId" element={<ItineraryPage tripId="t1" trip={t} itinerary={it} itineraries={[it]} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

/** The text as read, one space between elements; Intl's thin spaces as plain ones. */
const text = () =>
  container.innerHTML
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
const range = (a: string, b: string) => shortRange(a, b).replace(/\s+/g, " ");
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name);
const rows = () => [...container.querySelectorAll('[aria-label="Stops of Slow South"] > li')].map((li) => li.getAttribute("aria-label"));

describe("an itinerary's page, read", () => {
  it("reads as an itinerary: from the origin, each stop with the leg to it, its nights and dates, back home", () => {
    mount(itinerary());
    expect(container.querySelector("h2")!.textContent).toBe("Slow South");
    expect(text()).toContain("Cathedral towns and hot springs.");
    expect(rows()).toEqual(["Canterbury", "Bath"]);
    const [jul3, jul5, jul8] = ["2027-07-03", "2027-07-05", "2027-07-08"].map((d) => shortDate(d));
    // Each stop with its number on the map before its name.
    expect(text()).toContain(
      `From Antwerp ${jul3} → Drive from Antwerp to Canterbury: 3 h 20 driving · 250 km 1 Canterbury ${jul3} to ${jul5} 2 nights ` +
        `→ Drive from Canterbury to Bath: 4 h 10 driving · 300 km 2 Bath ${jul5} to ${jul8} 3 nights ` +
        `→ Drive from Bath to Antwerp: 7 h driving · 540 km Back to Antwerp ${jul8}`,
    );
    expect(container.querySelector('a[href="/trips/t1/route/stops/s2"]')!.textContent).toBe("Bath");
  });

  it("makes each leg a link to its own page while reading, and a plain line while editing", () => {
    mount(itinerary());
    const legs = [...container.querySelectorAll('a[href*="/legs/"]')].map((a) => a.getAttribute("href"));
    expect(legs).toEqual([0, 1, 2].map((i) => `/trips/t1/route/itineraries/i1/legs/${i}`));
    act(() => button("Edit stops")!.click());
    expect(container.querySelectorAll('a[href*="/legs/"]')).toHaveLength(0);
    expect(text()).toContain("Drive from Canterbury to Bath: 4 h 10 driving · 300 km");
  });

  it("says a leg's crossing apart from its driving, and the crossings on a line of their own in the totals", () => {
    const it = itinerary();
    it.summary = {
      ...it.summary,
      legs: it.summary.legs.map((l) =>
        l.index === 0
          ? { ...l, crossings: [{ kind: "train" as const, name: "Le Shuttle", distanceKm: 58.5, durationMinutes: 35 }], drivingDistanceKm: 191.9, drivingMinutes: 165 }
          : l,
      ),
      totalDrivingDistanceKm: 1031.9,
      totalDrivingMinutes: 835,
      totalCrossingDistanceKm: 58.5,
      totalCrossingMinutes: 35,
      crossingsCount: 1,
    };
    mount(it);
    expect(text()).toContain("Drive from Antwerp to Canterbury: 2 h 45 driving · 192 km + car shuttle train 35 min");
    const totals = container.querySelector('[aria-label="Totals"]')!.textContent!.replace(/\s+/g, " ");
    expect(totals).toContain("Driving13 h 55 · 1,032 km1 crossing35 min · 58 kmDoor to door14 h 30 · 1,090 km");
  });

  it("shows the route's pictures in a strip, each named and leading to its stop, and a small one per stop while reading", () => {
    const image = { url: "https://x/l.jpg", thumbUrl: "https://x/t.jpg", width: 1280, height: 853, credit: "Ann", license: "CC BY 4.0", sourcePageUrl: "https://x/p" };
    const it0 = itinerary({ images: [{ ...image, placeId: "p-s2", placeName: "Bath" }] });
    it0.stops[1] = { ...it0.stops[1]!, image };
    mount(it0);
    const strip = container.querySelector('[aria-label="Pictures of the places in Slow South"]')!;
    const tile = strip.querySelector("li")!;
    expect(tile.textContent).toBe("Bath");
    expect(tile.querySelector("a")!.getAttribute("href")).toBe("/trips/t1/route/stops/s2");
    expect(tile.querySelector("img")!.getAttribute("src")).toBe("https://x/t.jpg");
    const stops = container.querySelector('[aria-label="Stops of Slow South"]')!;
    expect(stops.querySelectorAll("img")).toHaveLength(1);
    // Without pictures: no strip at all.
    mount(itinerary());
    expect(container.querySelector('[aria-label="Pictures of the places in Slow South"]')).toBeNull();
    // Editing: the rows keep their room for the handles and steppers.
    act(() => root.unmount());
    root = createRoot(container);
    mount(it0, { edit: true });
    expect(container.querySelector('[aria-label="Stops of Slow South"]')!.querySelectorAll("img")).toHaveLength(0);
  });

  it("has no controls on the stops until Edit stops", () => {
    mount(itinerary());
    expect(container.querySelector('[aria-label="Drag Bath"]')).toBeNull();
    expect(container.querySelector('[aria-label="Nights in Bath"]')).toBeNull();
    expect(container.querySelector('[aria-label="Actions for Bath"]')).toBeNull();
    expect(button("Add a stop")).toBeUndefined();
    expect(button("Edit stops")).toBeDefined();
    expect(button("Choose this route")).toBeDefined();
    expect(container.querySelector('[aria-label="Actions for Slow South"]')).not.toBeNull();
  });

  it("leaves dates out while the trip has no start date", () => {
    mount(itinerary(), { trip: trip({ startDate: null }) });
    expect(text()).toContain("Canterbury 2 nights");
    expect(text()).not.toMatch(/Jul/);
  });

  it("shows the totals against the brief's nights, the distance, driving time and longest leg", () => {
    mount(itinerary(), { trip: trip({ totalNights: 6 }) });
    const totals = container.querySelector('[aria-label="Totals"]')!.textContent!.replace(/\s+/g, " ");
    expect(totals).toContain("5 of 6 nights");
    expect(totals).toContain("Driving14 h 30 · 1,090 km");
    expect(totals).toContain("Longest drive: Bath to Antwerp, 7 h");
  });

  it("says violations next to the stop or leg they concern, and general ones under the totals", () => {
    mount(
      itinerary({
        violations: [
          {
            code: "leg_too_long",
            severity: "error",
            message: "…",
            stopId: "s2",
            legIndex: 1,
            details: { leg: { fromName: "Canterbury", toName: "Bath" }, actualMinutes: 250, allowedMinutes: 240 },
          },
          {
            code: "leg_too_long",
            severity: "error",
            message: "…",
            legIndex: 2,
            details: { leg: { fromName: "Bath", toName: "Antwerp" }, actualMinutes: 420, allowedMinutes: 240 },
          },
          { code: "nights_total_mismatch", severity: "error", message: "…", details: { expected: 6, actual: 5 } },
        ],
      }),
    );
    const bath = container.querySelector('[aria-label="Stops of Slow South"] > li[aria-label="Bath"]')!;
    expect(bath.textContent).toContain("Canterbury to Bath takes 4 h 10 driving, longer than the 4 h limit on driving.");
    expect(text()).toMatch(/Back to Antwerp .* Bath to Antwerp takes 7 h driving, longer than the 4 h limit on driving\./);
    const totals = container.querySelector('[aria-label="Totals"]')!.textContent!;
    expect(totals).toContain("The stops add up to 5 nights, 1 night short of the 6 in the brief.");
  });
});

describe("an itinerary's page, editing", () => {
  it("opens editing from the link's state, and Done ends it", () => {
    mount(itinerary(), { edit: true });
    expect(container.querySelector('[aria-label="Drag Bath"]')).not.toBeNull();
    act(() => button("Done")!.click());
    expect(container.querySelector('[aria-label="Drag Bath"]')).toBeNull();
    act(() => button("Edit stops")!.click());
    expect(container.querySelector('[aria-label="Drag Bath"]')).not.toBeNull();
  });

  it("gives every stop a handle, a nights stepper and a menu, and offers Add a stop", () => {
    mount(itinerary(), { edit: true });
    for (const name of ["Canterbury", "Bath"]) {
      expect(container.querySelector(`[aria-label="Drag ${name}"]`)).not.toBeNull();
      expect(container.querySelector(`[aria-label="Nights in ${name}"]`)).not.toBeNull();
      expect(container.querySelector(`[aria-label="One night less in ${name}"]`)).not.toBeNull();
      expect(container.querySelector(`[aria-label="One night more in ${name}"]`)).not.toBeNull();
      expect(container.querySelector(`[aria-label="Actions for ${name}"]`)).not.toBeNull();
    }
    expect(button("Add a stop")).toBeDefined();
    // The dates shorten to fit next to the controls.
    expect(text()).toContain(range("2027-07-05", "2027-07-08"));
  });

  it("a tap on the stepper shows at once, in the stop, the following dates and the totals", () => {
    mount(itinerary(), { edit: true, trip: trip({ totalNights: 6 }) });
    act(() => button("One night more in Canterbury")!.click());
    expect(container.querySelector('[aria-label="Nights in Canterbury"]')!.textContent).toContain("3");
    expect(text()).toContain(range("2027-07-06", "2027-07-09"));
    expect(container.querySelector('[aria-label="Totals"]')!.textContent).toContain("6 of 6 nights");
  });

  it("never goes below one night", () => {
    const it1 = itinerary();
    it1.stops[0] = { ...it1.stops[0]!, nights: 1 };
    mount(it1, { edit: true });
    expect((button("One night less in Canterbury") as HTMLButtonElement).disabled).toBe(true);
  });
});

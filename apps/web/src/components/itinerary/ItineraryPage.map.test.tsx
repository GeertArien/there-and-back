// @vitest-environment happy-dom
// The itinerary's list and its map pointing at each other. Leaflet does not
// run here: the map is a stand-in that reports what it was given and plays
// back what a person does on the real one (hover a marker, click it, follow
// a popup's link), so the linking itself is what is tested.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { itinerary, trip } from "@/lib/testing/fixtures";
import type { RouteMapProps } from "@/components/RouteMap";
import { ItineraryPage } from "./ItineraryPage";

vi.mock("@/components/RouteMap", () => ({
  default: function FakeMap(props: RouteMapProps) {
    return (
      <div data-testid="map" data-highlight={props.highlight ?? ""} data-show={props.show?.key ?? ""}>
        {props.shape.markers.map((m) => (
          <button
            key={m.key}
            type="button"
            data-marker={m.key}
            onMouseEnter={() => props.onHighlight?.(m.key)}
            onMouseLeave={() => props.onHighlight?.(null)}
            onClick={() => props.onSelect?.(m.key)}
          >
            {m.popup?.title}
          </button>
        ))}
        {props.shape.markers.map((m) =>
          m.popup?.link ? (
            <a key={m.key} href={m.popup.link.href} onClick={(e) => (e.preventDefault(), props.onNavigate?.(m.popup!.link!.href))}>
              {m.popup.link.label} {m.name}
            </a>
          ) : null,
        )}
      </div>
    );
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const original = globalThis.IntersectionObserver;
beforeEach(() => {
  // Without an observer the map mounts straight away (LazyRouteMap's fallback).
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.IntersectionObserver = original;
});

function StopPage() {
  const location = useLocation();
  return <p data-testid="stop-page">{(location.state as { label?: string } | null)?.label}</p>;
}

async function mount() {
  const it = itinerary();
  act(() =>
    root.render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={["/trips/t1/route/itineraries/i1"]}>
          <Routes>
            <Route path="/trips/:tripId/route/itineraries/:itineraryId" element={<ItineraryPage tripId="t1" trip={trip()} itinerary={it} itineraries={[it]} />} />
            <Route path="/trips/:tripId/route/stops/:stopId" element={<StopPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  // The map's module loads lazily, after a tick.
  for (let i = 0; i < 5 && !container.querySelector('[data-testid="map"]'); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  expect(container.querySelector('[data-testid="map"]')).not.toBeNull();
}

const map = () => container.querySelector<HTMLElement>('[data-testid="map"]')!;
const row = (id: string) => container.querySelector<HTMLElement>(`li[data-stop-id="${id}"]`)!;
const hover = (el: Element, on: boolean) =>
  act(() => {
    el.dispatchEvent(new MouseEvent(on ? "mouseover" : "mouseout", { bubbles: true, relatedTarget: document.body }));
  });

describe("the itinerary's list and map, linked", () => {
  it("gives the map numbered stops with popups that link to the stop's page, and the legs to theirs", async () => {
    await mount();
    expect([...map().querySelectorAll("[data-marker]")].map((b) => b.textContent)).toEqual(["Antwerp", "1. Canterbury", "2. Bath"]);
    expect([...map().querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/trips/t1/route/stops/s1", "/trips/t1/route/stops/s2"]);
  });

  it("highlights a stop's marker while its row is under the pointer or has focus", async () => {
    await mount();
    hover(row("s2"), true);
    expect(map().dataset.highlight).toBe("s2");
    hover(row("s2"), false);
    expect(map().dataset.highlight).toBe("");
    act(() => row("s1").querySelector("a")!.focus());
    expect(map().dataset.highlight).toBe("s1");
  });

  it("highlights a row while its marker is under the pointer", async () => {
    await mount();
    expect(row("s2").dataset.hot).toBeUndefined();
    hover(map().querySelector('[data-marker="s2"]')!, true);
    expect(row("s2").dataset.hot).toBe("true");
    expect(row("s1").dataset.hot).toBeUndefined();
    hover(map().querySelector('[data-marker="s2"]')!, false);
    expect(row("s2").dataset.hot).toBeUndefined();
  });

  it("on a phone (the map above the list), Show on map goes up to the map with the stop's popup open", async () => {
    await mount();
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Show Bath on the map"]')!;
    act(() => button.click());
    expect(map().dataset.show).toBe("s2");
    expect(map().dataset.highlight).toBe("s2");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    // A marker clicked there does not pull the page down to the list.
    act(() => map().querySelector<HTMLButtonElement>('[data-marker="s1"]')!.click());
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("while editing there is nothing to show on the map per row; the numbers make way for the handles", async () => {
    await mount();
    expect(row("s1").querySelector("[data-map-number]")!.textContent).toBe("1");
    act(() => [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Edit stops"))!.click());
    expect(container.querySelector('button[aria-label="Show Bath on the map"]')).toBeNull();
    expect(row("s1").querySelector("[data-map-number]")).toBeNull();
  });

  it("a popup's link opens the stop's page in the app, with the way back to this itinerary", async () => {
    await mount();
    act(() => map().querySelector<HTMLAnchorElement>('a[href="/trips/t1/route/stops/s2"]')!.click());
    expect(container.querySelector('[data-testid="stop-page"]')!.textContent).toBe("Slow South");
  });
});

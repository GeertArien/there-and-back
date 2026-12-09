// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { shortDate } from "@/lib/format";
import { settingsStore } from "@/lib/stores/settings";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { connection, connectionLeg, ferryItinerary, place, trip } from "@/lib/testing/fixtures";
import type { ItineraryView, TripDetail } from "@/lib/types";
import { connectionPatch, minutesFrom, placementOf, placeSuggestions } from "./ConnectionSheet";
import { ItineraryPage } from "./ItineraryPage";

// An itinerary with a chosen connection (decision 59): the ferry's own row
// between the stops, its words, the totals, editing it, and the requests
// the page sends for it.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  settingsStore.save({ name: "Ann", token: "" });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const PATH = "/trips/t1/route/itineraries/i1";
const ferryTrip = () => trip({ startDate: "2027-06-26", totalNights: 5 });

function mount(it: ItineraryView, options: { edit?: boolean; trip?: TripDetail } = {}) {
  const t = options.trip ?? ferryTrip();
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

const text = (el: Element = container) =>
  el.innerHTML
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
const rows = () => [...container.querySelectorAll('[aria-label="Stops of By ferry"] > li')].map((li) => li.getAttribute("aria-label"));
const ferryRow = () => container.querySelector('li[aria-label="Ferry: DFDS IJmuiden – Newcastle"]')!;
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name);

/** Radix menus open from the keyboard in a test DOM; a pointer needs layout. */
function openMenu(trigger: HTMLElement) {
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent?.trim() === label);

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** The server: the trip, its places (the two ferry ports), and every change answered with the itinerary. */
function server(answer?: (req: SentRequest) => Response | undefined) {
  const ports = [
    place({ id: "p-ijmuiden", name: "IJmuiden ferry terminal", usedAsPort: true, usedIn: [] }),
    place({ id: "p-shields", name: "North Shields ferry terminal", usedAsPort: true, usedIn: [] }),
  ];
  return fakeFetch((req) => {
    const own = answer?.(req);
    if (own) return own;
    if (req.method === "GET" && req.url === "/api/trips/t1/places") return json(200, { places: ports });
    if (req.method === "GET" && req.url.startsWith("/api/trips/t1")) return json(200, { trip: ferryTrip() });
    if (req.method === "GET") return json(404, { error: { code: "not_found", message: "Not found." } });
    return json(200, { changeId: "ch1", itinerary: ferryItinerary() });
  });
}

describe("a connection in the itinerary, read", () => {
  it("is its own row in the sequence, with mode, name, ends, entered duration, nights on board and dates", () => {
    mount(ferryItinerary());
    expect(rows()).toEqual(["Ferry: DFDS IJmuiden – Newcastle", "Newcastle upon Tyne", "Edinburgh"]);
    const row = text(ferryRow());
    expect(row).toContain("Ferry · DFDS IJmuiden – Newcastle");
    expect(row).toContain("IJmuiden ferry terminal → North Shields ferry terminal");
    expect(row).toContain("16 h 15, as entered · 1 night on board");
    expect(row).toContain(`${shortDate("2027-06-26")} to ${shortDate("2027-06-27")}`);
    expect(ferryRow().querySelector('a[href="https://www.dfds.com/en-gb"]')).not.toBeNull();
    // Its name opens its leg's page.
    expect(ferryRow().querySelector(`a[href="${PATH}/legs/1"]`)!.textContent).toBe("DFDS IJmuiden – Newcastle");
  });

  it("keeps the drives to and from the ports as ordinary leg lines, never with the ferry in them", () => {
    mount(ferryItinerary());
    expect(text(ferryRow())).toContain("Drive from Antwerp to IJmuiden ferry terminal: 2 h 27 driving · 186 km");
    const newcastle = container.querySelector('li[aria-label="Newcastle upon Tyne"]')!;
    expect(text(newcastle)).toContain("Drive from North Shields ferry terminal to Newcastle upon Tyne: 18 min driving · 14 km");
    // The stops after the night on board start a day later.
    expect(text(newcastle)).toContain(`${shortDate("2027-06-27")} to ${shortDate("2027-06-29")}`);
  });

  it("names each mode in its own words", () => {
    const train = connection("c1", { mode: "car_train", carriesCar: true, name: "Le Shuttle", durationMinutes: 35, nightsOnBoard: 0 });
    const base = ferryItinerary();
    mount({ ...base, connections: [train], summary: { ...base.summary, legs: base.summary.legs.map((l) => (l.index === 1 ? connectionLeg(train, 1) : l)) } });
    const row = container.querySelector('li[aria-label="Car shuttle train: Le Shuttle"]')!;
    expect(text(row)).toContain("Car shuttle train · Le Shuttle");
    expect(text(row)).toContain("35 min, as entered");
    expect(text(row)).not.toContain("on board");
    // A daytime connection: one date, not a range.
    expect(text(row)).toContain(shortDate("2027-06-26"));
    expect(text(row)).not.toContain(`${shortDate("2027-06-26")} to`);
  });

  it("counts the nights on board and puts connections on their own line of the totals", () => {
    mount(ferryItinerary());
    const totals = container.querySelector('[aria-label="Totals"]')!.textContent!.replace(/\s+/g, " ");
    expect(totals).toContain("5 of 5 nights, 1 of them on board");
    expect(totals).toContain("Driving16 h 22 · 1,342 km");
    expect(totals).toContain("1 connection16 h 15 · about 487 km");
    expect(totals).toContain("Longest driving day: Edinburgh to Antwerp, 11 h 05");
  });

  it("says a missing duration calmly on the connection's own row", () => {
    const it = ferryItinerary({
      connections: [connection("c1", { durationMinutes: null })],
      violations: [{ code: "connection_duration_missing", severity: "warning", message: "…", connectionId: "c1", legIndex: 1 }],
    });
    mount(it);
    expect(text(ferryRow())).toContain("duration not known yet");
    expect(text(ferryRow())).toContain("No duration yet: take it from the operator's timetable and add it with Edit.");
  });

  it("says a travel day over several legs with the stop it ends at", () => {
    const it = ferryItinerary({
      violations: [
        {
          code: "leg_too_long",
          severity: "error",
          message: "…",
          legIndex: 0,
          stopId: "s1",
          details: { leg: { index: 0, fromName: "Antwerp", toName: "Newcastle upon Tyne" }, legIndexes: [0, 1, 2], actualMinutes: 270, allowedMinutes: 240 },
        },
      ],
    });
    mount(it);
    const newcastle = container.querySelector('li[aria-label="Newcastle upon Tyne"]')!;
    expect(text(newcastle)).toContain(
      "Antwerp to Newcastle upon Tyne is one travel day (legs 1 and 3, with ferry DFDS IJmuiden – Newcastle in between): 4 h 30 driving in all",
    );
  });
});

describe("a connection in the itinerary, editing", () => {
  it("has a handle and a menu like a stop, no stepper, and Add a connection next to Add a stop", () => {
    mount(ferryItinerary(), { edit: true });
    expect(container.querySelector('[aria-label="Drag ferry DFDS IJmuiden – Newcastle"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Actions for DFDS IJmuiden – Newcastle"]')).not.toBeNull();
    expect(ferryRow().querySelector('[aria-label^="Nights in"]')).toBeNull();
    expect(button("Add a stop", container)).toBeDefined();
    expect(button("Add a connection", container)).toBeDefined();
  });

  it("moves a stop up past the connection with a position that counts both", async () => {
    // The server takes its time, so the order shown meanwhile can be seen.
    let answer: (r: Response) => void = () => {};
    const { sent } = fakeFetch((req) => (req.method === "POST" ? new Promise<Response>((r) => (answer = r)) : json(404, {})));
    mount(ferryItinerary(), { edit: true });
    openMenu(container.querySelector<HTMLElement>('[aria-label="Actions for Newcastle upon Tyne"]')!);
    await act(async () => menuItem("Move up")!.click());
    await settle();
    expect(sent.find((r) => r.method === "POST")).toMatchObject({ url: "/api/stops/s1/move", body: { position: 0 } });
    // Shown at once, before the server answers: Newcastle first, then the ferry.
    expect(rows()).toEqual(["Newcastle upon Tyne", "Ferry: DFDS IJmuiden – Newcastle", "Edinburgh"]);
    await act(async () => answer(json(200, { changeId: "ch1", itinerary: ferryItinerary() })));
    await settle();
  });

  it("moves the connection itself", async () => {
    const { sent } = server();
    mount(ferryItinerary(), { edit: true });
    openMenu(container.querySelector<HTMLElement>('[aria-label="Actions for DFDS IJmuiden – Newcastle"]')!);
    expect(menuItem("Move up")!.getAttribute("aria-disabled")).toBe("true");
    await act(async () => menuItem("Move down")!.click());
    await settle();
    expect(sent.find((r) => r.method === "POST")).toMatchObject({ url: "/api/connections/c1/move", body: { position: 1 } });
  });

  it("removes a connection after asking", async () => {
    const { sent } = server();
    mount(ferryItinerary(), { edit: true });
    openMenu(container.querySelector<HTMLElement>('[aria-label="Actions for DFDS IJmuiden – Newcastle"]')!);
    await act(async () => menuItem("Remove…")!.click());
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!;
    expect(text(dialog)).toContain("DFDS IJmuiden – Newcastle");
    await act(async () => button("Remove", dialog)!.click());
    await settle();
    expect(sent.find((r) => r.method === "DELETE")).toMatchObject({ url: "/api/connections/c1" });
  });
});

/** Types into an input or textarea the way React notices. */
function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const field = (label: string) => {
  const dialog = document.querySelector('[role="dialog"]')!;
  const byLabel = [...dialog.querySelectorAll("label")].find((l) => l.textContent?.trim() === label);
  return byLabel ? dialog.querySelector<HTMLInputElement>(`#${CSS.escape(byLabel.htmlFor)}`)! : dialog.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
};

describe("the add and edit sheet", () => {
  it("adds a connection: a port of the trip picked, another typed, the duration, a night on board, at the start", async () => {
    const { sent } = server();
    const it = ferryItinerary({ connections: [], items: ferryItinerary().items.filter((i) => i.type === "stop") });
    mount(it, { edit: true });
    await act(async () => button("Add a connection", container)!.click());
    await settle();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(text(dialog)).toContain("Add a connection");
    // With nothing typed, the trip's ports are offered.
    act(() => field("From").focus());
    act(() => button("IJmuiden ferry terminal", dialog)!.click());
    type(field("To"), "Newcastle International Ferry Terminal");
    type(field("Name"), "DFDS IJmuiden – Newcastle");
    type(field("Hours"), "16");
    type(field("Minutes"), "15");
    act(() => button("One night more on board", dialog)!.click());
    type(field("Link"), "https://www.dfds.com/en-gb");
    choose(field("Where in the route") as unknown as HTMLSelectElement, "start");
    await act(async () => dialog.querySelector("form")!.requestSubmit());
    await settle();
    expect(sent.find((r) => r.method === "POST")).toEqual(
      expect.objectContaining({
        url: "/api/itineraries/i1/connections",
        body: {
          mode: "ferry",
          from: { placeId: "p-ijmuiden" },
          to: { placeName: "Newcastle International Ferry Terminal" },
          name: "DFDS IJmuiden – Newcastle",
          durationMinutes: 975,
          nightsOnBoard: 1,
          link: "https://www.dfds.com/en-gb",
          position: 0,
        },
      }),
    );
  });

  it("asks for the name and a whole duration before sending anything", async () => {
    const { sent } = server();
    mount(ferryItinerary(), { edit: true });
    await act(async () => button("Add a connection", container)!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    type(field("From"), "Hull ferry terminal");
    type(field("To"), "Rotterdam Europoort");
    await act(async () => dialog.querySelector("form")!.requestSubmit());
    expect(text(dialog)).toContain("Give the operator and route");
    type(field("Name"), "P&O Hull – Rotterdam");
    type(field("Minutes"), "75");
    await act(async () => dialog.querySelector("form")!.requestSubmit());
    expect(text(dialog)).toContain("Use whole hours, and minutes from 0 to 59.");
    expect(sent.filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("edits a connection: only what changed is sent", async () => {
    const { sent } = server();
    mount(ferryItinerary(), { edit: true });
    openMenu(container.querySelector<HTMLElement>('[aria-label="Actions for DFDS IJmuiden – Newcastle"]')!);
    await act(async () => menuItem("Edit connection")!.click());
    await settle();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(field("Hours").value).toBe("16");
    expect(field("Minutes").value).toBe("15");
    // No "where": an edit keeps the connection's place in the route.
    expect(field("Where in the route")).toBeNull();
    type(field("Minutes"), "30");
    await act(async () => dialog.querySelector("form")!.requestSubmit());
    await settle();
    expect(sent.find((r) => r.method === "PATCH")).toMatchObject({ url: "/api/connections/c1", body: { durationMinutes: 990 } });
  });
});

describe("the sheet's rules", () => {
  it("places a new connection at the end, the start or after a stop", () => {
    expect(placementOf("end")).toEqual({});
    expect(placementOf("start")).toEqual({ position: 0 });
    expect(placementOf("after:s3")).toEqual({ afterStopId: "s3" });
  });

  it("reads hours and minutes as whole minutes; empty is not known yet", () => {
    expect(minutesFrom("16", "15")).toBe(975);
    expect(minutesFrom("", "45")).toBe(45);
    expect(minutesFrom("12", "")).toBe(720);
    expect(minutesFrom(" ", "")).toBeNull();
    expect(minutesFrom("1.5", "")).toBeNaN();
    expect(minutesFrom("1", "60")).toBeNaN();
  });

  it("offers the trip's places that match, or its ports when nothing is typed", () => {
    const places = [
      place({ id: "a", name: "Hull ferry terminal", usedAsPort: true }),
      place({ id: "b", name: "York", usedAsPort: false }),
      place({ id: "c", name: "Hull", usedAsPort: false }),
    ];
    expect(placeSuggestions(places, "").map((p) => p.id)).toEqual(["a"]);
    expect(placeSuggestions(places, "hull").map((p) => p.id)).toEqual(["a", "c"]);
  });

  it("sends an end only when another place was picked or another name typed, and a cleared link as null", () => {
    const c = connection("c1");
    const same = {
      mode: c.mode,
      from: { placeId: c.fromPlaceId },
      to: { placeId: c.toPlaceId },
      name: c.name,
      durationMinutes: c.durationMinutes,
      nightsOnBoard: c.nightsOnBoard,
      link: c.link!,
      note: c.note,
    };
    expect(connectionPatch(c, same)).toEqual({});
    expect(connectionPatch(c, { ...same, to: { placeName: "Newcastle" }, link: "" })).toEqual({ to: { placeName: "Newcastle" }, link: null });
  });
});

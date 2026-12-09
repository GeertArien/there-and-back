// Chosen connections on a phone (decision 58): the owner's "Scotland & the
// North", out on the overnight DFDS ferry IJmuiden – Newcastle and home on
// the overnight P&O ferry Hull – Rotterdam, built through the page on a copy
// of the itinerary; then moving a stop past a ferry, changing a duration,
// and removing a ferry with Undo. The terminals are the fixture geocoder's
// recorded places, and the drives to and from them its recorded routes.
import { Api, expect, openItinerary, shownPlaces, signIn, stopMenu, stopRow, test, type Itinerary } from "./support";
import type { Page } from "@playwright/test";

let api: Api;
test.beforeEach(async ({ context }) => {
  api = await Api.as("Setup");
  await signIn(context, "Anna");
});
test.afterEach(async () => {
  await api.dispose();
});

const OUT = "DFDS IJmuiden – Newcastle";
const HOME = "P&O Hull – Rotterdam";
const ferryRow = (page: Page, name: string) => page.getByRole("listitem", { name: `Ferry: ${name}`, exact: true });

// The terminals as the fixture geocoder has them recorded.
const IJMUIDEN = { placeName: "IJmuiden ferry terminal", lat: 52.4631, lon: 4.58587 };
const NORTH_SHIELDS = { placeName: "North Shields ferry terminal", lat: 54.99227, lon: -1.45347 };
const HULL = { placeName: "Hull ferry terminal", lat: 53.74189, lon: -0.27914 };
const EUROPOORT = { placeName: "Rotterdam Europoort", lat: 51.93287, lon: 4.17365 };

/** "By ferry": a copy of "By car" with both ferries, added through the API. */
async function byFerry(title: string): Promise<{ tripId: string; it: Itinerary }> {
  const tripId = await api.scotlandTrip(title);
  const id = await api.copy((await api.itinerary(tripId, "By car")).id, "By ferry");
  await api.addConnection(id, { from: IJMUIDEN, to: NORTH_SHIELDS, mode: "ferry", name: OUT, durationMinutes: 975, nightsOnBoard: 1, position: 0 });
  await api.addConnection(id, { from: HULL, to: EUROPOORT, mode: "ferry", name: HOME, durationMinutes: 720, nightsOnBoard: 1 });
  return { tripId, it: await api.itinerary(tripId, "By ferry") };
}

/** The route's items as the API has them: place names and connection names in order. */
async function itemsOf(tripId: string): Promise<string[]> {
  const it = await api.itinerary(tripId, "By ferry");
  return it.items.map((item) =>
    item.type === "stop" ? it.stops.find((s) => s.id === item.id)!.placeName : it.connections.find((c) => c.id === item.id)!.name,
  );
}

test("the owner's two ferries, added through the page: rows, dates, nights and totals, no day over the limit, the map and the leg", async ({ page }) => {
  const tripId = await api.scotlandTrip("Scotland & the North");
  await api.copy((await api.itinerary(tripId, "By car")).id, "By ferry");
  await openItinerary(page, api, tripId, "By ferry", { edit: true });
  // Through the tunnel the first day is far over the limit.
  await expect(stopRow(page, "By ferry", "Newcastle upon Tyne")).toContainText("longer than the 4 h limit on driving");

  await test.step("the ferry out: looked up by name, 16 h 15, one night on board, at the start", async () => {
    await page.getByRole("button", { name: "Add a connection" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a connection" });
    await expect(sheet.getByRole("combobox", { name: "How" })).toHaveValue("ferry");
    await sheet.getByRole("textbox", { name: "From", exact: true }).fill("Felison Terminal IJmuiden");
    await sheet.getByRole("textbox", { name: "To", exact: true }).fill("International Passenger Terminal North Shields");
    await sheet.getByRole("textbox", { name: "Name" }).fill(OUT);
    await sheet.getByRole("spinbutton", { name: "Hours" }).fill("16");
    await sheet.getByRole("spinbutton", { name: "Minutes" }).fill("15");
    await sheet.getByRole("button", { name: "One night more on board" }).click();
    await sheet.getByRole("textbox", { name: "Link" }).fill("https://www.dfds.com/en-gb/ferry-routes/amsterdam-newcastle");
    await sheet.getByRole("combobox", { name: "Where in the route" }).selectOption("start");
    await sheet.getByRole("button", { name: "Add connection" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: `Added the ferry "${OUT}" to "By ferry".` })).toBeVisible();
    await expect.poll(() => itemsOf(tripId)).toEqual([OUT, "Newcastle upon Tyne", "Edinburgh", "Pitlochry", "Alnwick", "York"]);
  });

  await test.step("the ferry home: at the end, as the sheet offers first", async () => {
    await page.getByRole("button", { name: "Add a connection" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a connection" });
    await expect(sheet.getByRole("combobox", { name: "Where in the route" })).toHaveValue("end");
    await sheet.getByRole("textbox", { name: "From", exact: true }).fill("Hull Ferry Terminal");
    await sheet.getByRole("textbox", { name: "To", exact: true }).fill("Europoort");
    await sheet.getByRole("textbox", { name: "Name" }).fill(HOME);
    await sheet.getByRole("spinbutton", { name: "Hours" }).fill("12");
    await sheet.getByRole("button", { name: "One night more on board" }).click();
    await sheet.getByRole("button", { name: "Add connection" }).click();
    await expect(sheet).toBeHidden();
    await expect.poll(() => itemsOf(tripId)).toEqual([OUT, "Newcastle upon Tyne", "Edinburgh", "Pitlochry", "Alnwick", "York", HOME]);
  });

  await page.getByRole("button", { name: "Done" }).click();

  await test.step("each ferry is a row of its own with its entered duration, its night on board and its dates", async () => {
    await expect
      .poll(() => shownPlaces(page, "By ferry"))
      .toEqual([`Ferry: ${OUT}`, "Newcastle upon Tyne", "Edinburgh", "Pitlochry", "Alnwick", "York", `Ferry: ${HOME}`]);
    const out = ferryRow(page, OUT);
    await expect(out).toContainText("16 h 15, as entered · 1 night on board");
    await expect(out).toContainText("→");
    await expect(out.getByRole("link", { name: "dfds.com" })).toBeVisible();
    await expect(ferryRow(page, HOME)).toContainText("12 h, as entered · 1 night on board");
    // The drive to the port is an ordinary leg; the drive from the far port to Newcastle too.
    await expect(out).toContainText(/Drive from Antwerp to .+:\s*\d+ h \d+ driving/);
    await expect(stopRow(page, "By ferry", "Newcastle upon Tyne")).toContainText(/Drive from .+ to Newcastle upon Tyne:\s*\d+ min driving/);
    const it = await api.itinerary(tripId, "By ferry");
    expect(it.connections.map((c) => [c.name, c.departureDate, c.arrivalDate])).toEqual([
      [OUT, "2027-06-26", "2027-06-27"],
      [HOME, "2027-07-07", "2027-07-08"],
    ]);
  });

  await test.step("12 nights with the two on board, the connections apart from driving, and no day over the limit", async () => {
    const totals = page.getByRole("region", { name: "Totals" });
    await expect(totals).toContainText("12 of 12 nights, 2 of them on board");
    await expect(totals).toContainText(/2 connections\s*28 h 15 · about \d+ km/);
    await expect(totals).toContainText("Longest driving day: Pitlochry to Alnwick, 3 h 14");
    await expect(page.getByText("longer than the 4 h limit")).toHaveCount(0);
    const it = await api.itinerary(tripId, "By ferry");
    expect(it.summary.nightsOnBoard).toBe(2);
    expect(it.violations).toEqual([]);
  });

  await test.step("the ferry's line on the map: its popup, and Open leg to its page", async () => {
    const line = page.locator("path.map-connection-hit").first();
    await line.scrollIntoViewIfNeeded();
    await line.click();
    const popup = page.locator(".leaflet-popup");
    await expect(popup).toContainText(`Ferry: ${OUT}`);
    await expect(popup).toContainText("16 h 15, as entered · 1 night on board");
    await popup.getByRole("link", { name: "Open leg" }).click();
    await expect(page).toHaveURL(/\/legs\/1$/);
    await expect(page.getByText("Leg 2 of 10")).toBeVisible();
    await expect(page.getByText(`Ferry · ${OUT}`)).toBeVisible();
    await expect(page.getByText("16 h 15, as entered")).toBeVisible();
    await expect(page.getByText(/about \d+ km in a straight line/)).toBeVisible();
    await expect(page.getByText("A connection is not driving, so it does not count towards the limit")).toBeVisible();
  });
});

test("a stop moved past a ferry, a duration changed, a ferry removed and put back with Undo", async ({ page }) => {
  const { tripId, it } = await byFerry("Ferry edits");
  const home = it.connections.find((c) => c.name === HOME)!;
  await openItinerary(page, api, tripId, "By ferry", { edit: true });

  await test.step("York moved down goes after the ferry home: positions count stops and connections", async () => {
    await stopMenu(page, "York", "Move down");
    await expect.poll(() => itemsOf(tripId)).toEqual([OUT, "Newcastle upon Tyne", "Edinburgh", "Pitlochry", "Alnwick", HOME, "York"]);
    await expect(page.getByRole("status").filter({ hasText: "Moved York to stop 5." })).toBeVisible();
    // And back up, past the ferry again.
    await stopMenu(page, "York", "Move up");
    await expect.poll(() => itemsOf(tripId)).toEqual([OUT, "Newcastle upon Tyne", "Edinburgh", "Pitlochry", "Alnwick", "York", HOME]);
  });

  await test.step("the ferry home's duration changed in the sheet", async () => {
    await page.getByRole("button", { name: `Actions for ${HOME}` }).click();
    await page.getByRole("menuitem", { name: "Edit connection" }).click();
    const sheet = page.getByRole("dialog", { name: "Edit connection" });
    await expect(sheet.getByRole("spinbutton", { name: "Hours" })).toHaveValue("12");
    await sheet.getByRole("spinbutton", { name: "Minutes" }).fill("30");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet).toBeHidden();
    await expect.poll(async () => (await api.itinerary(tripId, "By ferry")).connections.find((c) => c.id === home.id)!.durationMinutes).toBe(750);
    await expect(ferryRow(page, HOME)).toContainText("12 h 30, as entered");
  });

  await test.step("removed after a question; Undo puts it back with the same id", async () => {
    await page.getByRole("button", { name: `Actions for ${HOME}` }).click();
    await page.getByRole("menuitem", { name: "Remove…" }).click();
    await page.getByRole("alertdialog", { name: `Remove the ferry "${HOME}"?` }).getByRole("button", { name: "Remove" }).click();
    await expect(ferryRow(page, HOME)).toHaveCount(0);
    await expect.poll(() => itemsOf(tripId)).not.toContain(HOME);
    await page.getByRole("status").filter({ hasText: `Removed the ferry "${HOME}".` }).getByRole("button", { name: "Undo" }).click();
    await expect(ferryRow(page, HOME)).toBeVisible();
    await expect.poll(async () => (await api.itinerary(tripId, "By ferry")).connections.map((c) => c.id)).toContain(home.id);
  });
});

test("the ports last in Places, and the ferries to book ahead", async ({ page }) => {
  const { tripId, it } = await byFerry("Ferry places");

  await test.step("Places: the terminals last, under Ports and stations, said as ferry ports", async () => {
    await page.goto(`/trips/${tripId}/route/places`);
    const ports = page.getByRole("region", { name: "Ports and stations" });
    await expect(ports.getByRole("listitem", { name: "Hull ferry terminal" })).toContainText(`Ferry port for ${HOME} in “By ferry”`);
    await expect(ports.getByRole("listitem")).toHaveText([/^Hull ferry terminal/, /^IJmuiden ferry terminal/, /^North Shields ferry terminal/, /^Rotterdam Europoort/]);
    // The last group, after every place to visit.
    await expect(page.getByRole("heading", { level: 3 }).last()).toHaveText("Ports and stations");
    await expect(page.getByRole("listitem", { name: "York" })).toContainText("In “By car” and “By ferry”");
  });

  await test.step("Book ahead: the ferries with their dates, in route order", async () => {
    await page.goto(`/trips/${tripId}/route/itineraries/${it.id}/book-ahead`);
    const list = page.getByRole("list", { name: "To book ahead in By ferry" });
    await expect(list.locator(":scope > li")).toHaveCount(2);
    const names = await list.locator(":scope > li").evaluateAll((items) => items.map((li) => li.getAttribute("aria-label")));
    expect(names).toEqual([`Ferry: ${OUT}`, `Ferry: ${HOME}`]);
    await expect(list.getByRole("listitem", { name: `Ferry: ${OUT}` })).toContainText("IJmuiden ferry terminal → North Shields ferry terminal");
    await list.getByRole("link", { name: OUT }).click();
    await expect(page).toHaveURL(/\/legs\/1$/);
  });
});

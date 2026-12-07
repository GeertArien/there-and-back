// Changing one itinerary by hand on its own page: reached from its card on
// Options, read first, then "Edit stops" for Move up / Move down, nights,
// adding and removing (with Undo), and the legs as links to their own page.
// Everything is checked through the REST API.
import { Api, expect, openItinerary, placesOf, shownPlaces, signIn, stopList, stopMenu, stopRow, test } from "./support";

const slowName = "Slow Heart of England";
let api: Api;
test.beforeEach(async ({ context }) => {
  api = await Api.as("Setup");
  await signIn(context, "Anna");
});
test.afterEach(async () => {
  await api.dispose();
});

test("from its card on Options to its page and back; the legs open their own page", async ({ page }) => {
  const tripId = await api.ukTrip("Itinerary page");
  const slow = await api.itinerary(tripId, slowName);
  await page.goto(`/trips/${tripId}/route/options`);
  const card = page.getByRole("article", { name: slowName });

  await test.step("the card's name opens the page to read", async () => {
    await card.getByRole("link", { name: slowName, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/route/itineraries/${slow.id}$`));
    await expect(page.getByRole("heading", { level: 2, name: slowName })).toBeVisible();
    await expect(stopList(page, slowName).locator(":scope > li")).toHaveCount(7);
    await expect(page.getByRole("button", { name: "Drag Rye" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Totals" })).toContainText("21 of 21 nights");
  });

  await test.step("a leg opens its page, which goes back to the itinerary", async () => {
    await page.getByRole("link", { name: /^Drive from Rye to Oxford:/ }).click();
    await expect(page).toHaveURL(new RegExp(`/route/itineraries/${slow.id}/legs/1$`));
    await expect(page.getByRole("heading", { level: 2, name: "Rye to Oxford" })).toBeVisible();
    await expect(page.getByText(`Leg 2 of 8 in “${slowName}”`)).toBeVisible();
    await expect(page.getByRole("img", { name: "Map of the leg from Rye to Oxford." })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: "Rye to Oxford" })).toBeVisible();
    await page.getByRole("link", { name: slowName }).first().click();
    await expect(page).toHaveURL(new RegExp(`/route/itineraries/${slow.id}$`));
  });

  await test.step("a stop's page goes back to the itinerary, the itinerary back to Options", async () => {
    await page.getByRole("link", { name: "Oxford", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Oxford" })).toBeVisible();
    await page.getByRole("link", { name: slowName }).click();
    await expect(page.getByRole("heading", { level: 2, name: slowName })).toBeVisible();
    await page.getByRole("link", { name: "Options" }).first().click();
    await expect(page).toHaveURL(/\/route\/options$/);
  });

  await test.step('"Edit stops" on the card opens the page ready to edit', async () => {
    await card.getByRole("link", { name: "Edit stops" }).click();
    await expect(page.getByRole("button", { name: "Drag Rye" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
    // While editing, the legs are figures, not links.
    await expect(page.getByRole("link", { name: /^Drive from / })).toHaveCount(0);
  });
});

test("Move up and Move down, from the stop's menu", async ({ page }) => {
  const tripId = await api.ukTrip("Move up and down");
  await openItinerary(page, api, tripId, slowName, { edit: true });

  await stopMenu(page, "Oxford", "Move up");
  const up = ["Oxford", "Rye", "Chipping Campden", "Stratford-upon-Avon", "Cambridge", "Norwich", "Canterbury"];
  await expect.poll(() => shownPlaces(page, slowName)).toEqual(up);
  await expect.poll(() => placesOf(api, tripId, slowName)).toEqual(up);
  await expect(page.getByRole("status").filter({ hasText: "Moved Oxford to stop 1." })).toBeVisible();

  await stopMenu(page, "Cambridge", "Move down");
  const down = ["Oxford", "Rye", "Chipping Campden", "Stratford-upon-Avon", "Norwich", "Cambridge", "Canterbury"];
  await expect.poll(() => placesOf(api, tripId, slowName)).toEqual(down);
  await expect.poll(() => shownPlaces(page, slowName)).toEqual(down);

  // The first can not go up, the last not down.
  await page.getByRole("button", { name: "Actions for Oxford" }).click();
  await expect(page.getByRole("menuitem", { name: "Move up" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Actions for Canterbury" }).click();
  await expect(page.getByRole("menuitem", { name: "Move down" })).toBeDisabled();
});

test("nights: three taps are one change, with Undo", async ({ page }) => {
  const tripId = await api.ukTrip("Nights");
  const rye = (await api.itinerary(tripId, slowName)).stops.find((s) => s.placeName === "Rye")!;
  await openItinerary(page, api, tripId, slowName, { edit: true });
  const changesBefore = (await api.changes(tripId)).length;

  const more = page.getByRole("button", { name: "One night more in Rye" });
  await more.click();
  await more.click();
  await more.click();
  await expect(page.getByRole("group", { name: "Nights in Rye" })).toContainText(`${rye.nights + 3}`);
  await expect(page.getByRole("region", { name: "Totals" })).toContainText("24 of 21 nights");
  await expect.poll(async () => (await api.itinerary(tripId, slowName)).stops.find((s) => s.id === rye.id)!.nights).toBe(rye.nights + 3);
  const toast = page.getByRole("status").filter({ hasText: `Rye: ${rye.nights + 3} nights.` });
  await expect(toast).toBeVisible();
  expect((await api.changes(tripId)).length).toBe(changesBefore + 1);
  await expect(page.getByRole("region", { name: "Totals" })).toContainText("The stops add up to 24 nights, 3 nights more than the 21 in the brief.");

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await api.itinerary(tripId, slowName)).stops.find((s) => s.id === rye.id)!.nights).toBe(rye.nights);
  await expect(page.getByRole("group", { name: "Nights in Rye" })).toContainText(`${rye.nights}`);
  await expect(page.getByRole("region", { name: "Totals" })).toContainText("21 of 21 nights");
});

test("add a stop at the end, move it, remove another and undo that", async ({ page }) => {
  const tripId = await api.ukTrip("Add and remove");
  await openItinerary(page, api, tripId, slowName, { edit: true });
  const before = await placesOf(api, tripId, slowName);

  await test.step("add York: the sheet looks the place up, the stop is appended", async () => {
    await page.getByRole("button", { name: "Add a stop" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a stop" });
    await sheet.getByRole("textbox", { name: "Place" }).fill("York");
    await sheet.getByRole("spinbutton", { name: "Nights" }).fill("2");
    await sheet.getByRole("button", { name: "Add stop" }).click();
    await expect(sheet).toBeHidden();
    await expect.poll(() => placesOf(api, tripId, slowName)).toEqual([...before, "York"]);
    await expect(stopRow(page, slowName, "York")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: `Added York to "${slowName}".` })).toBeVisible();
  });

  await test.step("then movable like any other stop", async () => {
    await stopMenu(page, "York", "Move up");
    await expect.poll(() => placesOf(api, tripId, slowName)).toEqual([...before.slice(0, -1), "York", before.at(-1)!]);
  });

  await test.step("remove Oxford after a question; Undo in the notice puts it back with the same id", async () => {
    const oxford = (await api.itinerary(tripId, slowName)).stops.find((s) => s.placeName === "Oxford")!;
    await stopMenu(page, "Oxford", "Remove…");
    await page.getByRole("alertdialog", { name: "Remove Oxford?" }).getByRole("button", { name: "Remove" }).click();
    await expect(stopRow(page, slowName, "Oxford")).toHaveCount(0);
    await expect.poll(() => placesOf(api, tripId, slowName)).not.toContain("Oxford");
    await page.getByRole("status").filter({ hasText: "Removed Oxford." }).getByRole("button", { name: "Undo" }).click();
    await expect(stopRow(page, slowName, "Oxford")).toBeVisible();
    await expect.poll(async () => (await api.itinerary(tripId, slowName)).stops.find((s) => s.placeName === "Oxford")?.id).toBe(oxford.id);
  });
});

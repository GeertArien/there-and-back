// The acceptance flow, start to finish, as two people would use it on a
// phone: first run, a trip, the brief through the assistant's interview,
// four options, a new option the assistant mixes from two of them, a copy
// of it adjusted by hand on its own page, the chosen route, researched ideas
// from the assistant, and undoing one of its changes from the chat.
import { TOKEN } from "../env";
import { Api, closeAssistant, expect, openAssistant, placesOf, reply, send, shownPlaces, stopMenu, stopRow, test } from "./support";

test("plan a trip from the first run to researched ideas", async ({ page }) => {
  const api = await Api.as("Checker");
  let tripId = "";

  await test.step("first run: name and access token", async () => {
    await page.goto("/trips");
    const sheet = page.getByRole("dialog", { name: "Welcome" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("textbox", { name: "Your name" }).fill("Anna");
    // The server refused the first request (401), so the sheet asks for the token too.
    await sheet.getByLabel("Access token").fill(TOKEN);
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("button", { name: "New trip" })).toBeVisible();
  });

  await test.step("create a trip", async () => {
    await page.getByRole("button", { name: "New trip" }).click();
    await page.getByRole("textbox", { name: "Title of the new trip" }).fill("UK summer");
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page).toHaveURL(/\/trips\/[^/]+\/route\/brief$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("UK summer");
    tripId = /\/trips\/([^/]+)\//.exec(page.url())![1]!;
  });

  await test.step("brief interview with the assistant: three questions, then the brief is saved", async () => {
    const panel = await openAssistant(page);
    await panel.getByRole("button", { name: "Brief interview" }).click();
    await reply(panel, "nights per stop");
    await send(panel, "Two or three nights, three in cities.");
    await reply(panel, "longest drive");
    await send(panel, "About four and a half hours.");
    await reply(panel, "not want to miss");
    await send(panel, "Bath, York and the Highlands.");
    await reply(panel, "Shall I generate a few itinerary options?");
    await expect(panel.getByRole("group", { name: /^Change: / })).toHaveCount(1);
    await closeAssistant(page);
  });

  await test.step("the Brief shows the saved origin, nights and drive limit", async () => {
    await expect(page.getByText("Starts and ends in").locator("..")).toContainText("Antwerp");
    await expect(page.getByText("Nights in total").locator("..")).toContainText("21 nights");
    await expect(page.getByText("Longest drive per leg").locator("..")).toContainText(/4\.5 h|4½ h|4 h 30/);
  });

  await test.step("generate options: four itineraries on Itineraries", async () => {
    const panel = await openAssistant(page);
    // The thread is not empty any more: the flows stay as quiet actions above the message box.
    await panel.getByRole("group", { name: "Start a flow" }).getByRole("button", { name: "Generate options" }).click();
    await reply(panel, "Here are 4 options");
    await closeAssistant(page);

    await page.getByRole("navigation", { name: "Route" }).getByRole("link", { name: "Itineraries", exact: true }).click();
    const cards = page.getByRole("article");
    await expect(cards).toHaveCount(4);
    for (const card of await cards.all()) {
      await expect(card.getByRole("region", { name: "Stops" }).getByRole("listitem").nth(1)).toBeVisible();
      await expect(card.getByRole("region", { name: "Totals" })).toContainText(/\d km/);
      await expect(card.getByRole("region", { name: "Totals" })).toContainText(/Longest drive: .+ to .+, \d+ h/);
      // The Channel Tunnel is a crossing, said apart from the driving.
      await expect(card.getByRole("region", { name: "Totals" })).toContainText(/Driving\s*\d+ h.*\d crossings?\s*\d.*Door to door\s*\d+ h/);
      await expect(card.getByRole("img", { name: /^Map of the route: Antwerp, / })).toBeVisible();
    }
    for (const it of await api.itineraries(tripId)) {
      expect(it.violations.filter((v) => v.severity === "error"), it.name).toEqual([]);
    }
  });

  await test.step("Mix options: the assistant builds one route from two options", async () => {
    const panel = await openAssistant(page);
    await panel.getByRole("group", { name: "Start a flow" }).getByRole("button", { name: "Mix options" }).click();
    await reply(panel, "Which two shall I mix");
    await send(panel, "Take the coast from Southern Coasts and Wales from Wales and the Marches");
    await reply(panel, "Shall I choose it?");
    await expect(panel.getByRole("group", { name: /^Change: Created "Coast and Wales"/ })).toHaveCount(1);
    await closeAssistant(page);
    await expect(page.getByRole("article", { name: "Coast and Wales" })).toBeVisible();

    // Stops from another option are in it: Tenby comes from "Wales and the Marches", as a copy (a new id).
    const wales = await api.itinerary(tripId, "Wales and the Marches");
    const mixed = await api.itinerary(tripId, "Coast and Wales");
    const tenby = mixed.stops.find((s) => s.placeName === "Tenby")!;
    expect(wales.stops.map((s) => s.placeName)).toContain("Tenby");
    expect(wales.stops.map((s) => s.id)).not.toContain(tenby.id);
    expect(mixed.summary.totalNights).toBe(21);
  });

  await test.step('copy "Coast and Wales" as "Our mix" on Itineraries', async () => {
    await page.getByRole("button", { name: "Actions for Coast and Wales" }).click();
    await page.getByRole("menuitem", { name: "Copy" }).click();
    const dialog = page.getByRole("dialog", { name: "Copy itinerary" });
    await dialog.getByRole("textbox", { name: "Name of the copy" }).fill("Our mix");
    await dialog.getByRole("button", { name: "Copy" }).click();
    await expect(page.getByRole("article", { name: "Our mix" })).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(6);
    expect(await placesOf(api, tripId, "Our mix")).toEqual(await placesOf(api, tripId, "Coast and Wales"));
  });

  await test.step('adjust "Our mix" by hand on its page: a stop moved, nights shifted', async () => {
    await page.getByRole("article", { name: "Our mix" }).getByRole("link", { name: "Edit stops" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Our mix" })).toBeVisible();
    const before = await placesOf(api, tripId, "Our mix");

    // St Davids before Tenby.
    await stopMenu(page, "St Davids", "Move up");
    const at = before.indexOf("Tenby");
    const moved = [...before.slice(0, at), "St Davids", "Tenby", ...before.slice(at + 2)];
    expect(before[at + 1]).toBe("St Davids");
    await expect.poll(() => placesOf(api, tripId, "Our mix")).toEqual(moved);
    await expect.poll(() => shownPlaces(page, "Our mix")).toEqual(moved);
    // The legs follow the new order, with figures from the routing service.
    await expect(stopRow(page, "Our mix", "Tenby").getByText("Drive from St Davids to Tenby:").locator("..")).toContainText(/\d+ km/);

    // One night less in St Ives, one more in Bath: still 21.
    const nightsOf = async (name: string) => (await api.itinerary(tripId, "Our mix")).stops.find((s) => s.placeName === name)!.nights;
    const [stIves, bath] = [await nightsOf("St Ives"), await nightsOf("Bath")];
    await page.getByRole("button", { name: "One night less in St Ives" }).click();
    await page.getByRole("button", { name: "One night more in Bath" }).click();
    await expect.poll(() => nightsOf("St Ives")).toBe(stIves - 1);
    await expect.poll(() => nightsOf("Bath")).toBe(bath + 1);
    await expect(page.getByRole("region", { name: "Totals" })).toContainText("21 of 21 nights");
    await page.getByRole("button", { name: "Done" }).click();
  });

  await test.step('choose "Our mix" on its page: only one is chosen', async () => {
    await api.choose((await api.itinerary(tripId, "Grand North")).id);
    await page.getByRole("button", { name: "Choose this route" }).click();
    await expect(page.getByText("This is the route you will travel.")).toBeVisible();
    await expect.poll(async () => (await api.itineraries(tripId)).filter((it) => it.chosen).map((it) => it.name)).toEqual(["Our mix"]);
    await page.getByRole("link", { name: "Itineraries", exact: true }).click();
    await expect(page.getByRole("article", { name: "Our mix" })).toContainText("This is the route you will travel.");
    await expect(page.getByText("This is the route you will travel.")).toHaveCount(1);
    await expect(page.getByRole("article", { name: "Grand North" }).getByRole("button", { name: "Choose this route" })).toBeVisible();
  });

  await test.step('ask the assistant for "ideas for Bath": change lines with Undo', async () => {
    const panel = await openAssistant(page);
    await send(panel, "Can you find some ideas for Bath?");
    await reply(panel, "two ideas to Bath, in every itinerary that goes there");
    const changes = panel.getByRole("group", { name: /^Change: Added the idea/ });
    await expect(changes).toHaveCount(2);
    await expect(panel.getByRole("button", { name: 'Undo: Added the idea "The Roman Baths, Bath" to Bath' })).toBeVisible();
    await expect(panel.getByRole("button", { name: 'Undo: Added the idea "Thermae Bath Spa" to Bath' })).toBeVisible();
    await closeAssistant(page);
  });

  await test.step("the stop page of Bath shows the two ideas with safe links, one to book ahead", async () => {
    await page.getByRole("article", { name: "Our mix" }).getByRole("link", { name: "Bath", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Bath" })).toBeVisible();
    const ideas = page.getByRole("list", { name: "Ideas for Bath" });
    await expect(ideas.getByRole("listitem")).toHaveCount(2);
    const links = ideas.getByRole("link");
    await expect(links).toHaveCount(2);
    for (const link of await links.all()) {
      expect(await link.getAttribute("href")).toMatch(/^https:\/\//);
      expect(await link.getAttribute("rel")).toContain("noopener");
      await expect(link).toHaveAttribute("target", "_blank");
    }
    const bookAhead = page.getByRole("list", { name: "To book ahead in Our mix" });
    await expect(bookAhead).toContainText("The Roman Baths, Bath");
    await expect(bookAhead).not.toContainText("Thermae Bath Spa");
  });

  await test.step("undo one of the assistant's changes from the chat", async () => {
    const panel = await openAssistant(page);
    await panel.getByRole("button", { name: 'Undo: Added the idea "Thermae Bath Spa" to Bath' }).click();
    await expect(panel.getByRole("group", { name: 'Change: Added the idea "Thermae Bath Spa" to Bath' })).toContainText("Undone");
    await closeAssistant(page);
    const ideas = page.getByRole("list", { name: "Ideas for Bath" });
    await expect(ideas.getByRole("listitem")).toHaveCount(1);
    await expect(ideas).toContainText("The Roman Baths, Bath");
    await expect(ideas).not.toContainText("Thermae Bath Spa");
  });

  await api.dispose();
});

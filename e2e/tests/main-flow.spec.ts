// The acceptance flow, start to finish, as two people would use it on a
// phone: first run, a trip, the brief through the assistant's interview,
// four options, a copy mixed by hand, the chosen route, researched ideas
// from the assistant, and undoing one of its changes from the chat.
import type { Locator, Page } from "@playwright/test";
import { TOKEN } from "../env";
import { Api, expect, findStop, test } from "./support";

/** The assistant's panel, opened from the trip header. */
async function openAssistant(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Assistant" });
  await expect(panel).toBeVisible();
  return panel;
}

async function closeAssistant(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Close the assistant" }).click();
  await expect(page.getByRole("dialog", { name: "Assistant" })).toBeHidden();
}

/** Types a message and sends it (on a phone Enter is a new line, so with Send). */
async function send(panel: Locator, text: string): Promise<void> {
  await panel.getByRole("textbox", { name: "Message" }).fill(text);
  await panel.getByRole("button", { name: "Send" }).click();
}

/** Waits until the assistant's reply containing `text` is there and its run is over. */
async function reply(panel: Locator, text: string | RegExp): Promise<void> {
  await expect(panel.getByRole("log", { name: "Conversation" })).toContainText(text, { timeout: 15_000 });
  await expect(panel.getByRole("log", { name: "Conversation" })).toHaveAttribute("aria-busy", "false");
}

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

  await test.step("generate options: four itineraries on Compare", async () => {
    const panel = await openAssistant(page);
    // The thread is not empty any more: the flows stay as quiet actions above the message box.
    await panel.getByRole("group", { name: "Start a flow" }).getByRole("button", { name: "Generate options" }).click();
    await reply(panel, "Here are 4 options");
    await closeAssistant(page);

    await page.getByRole("navigation", { name: "Route" }).getByRole("link", { name: "Compare" }).click();
    const cards = page.getByRole("article");
    await expect(cards).toHaveCount(4);
    for (const card of await cards.all()) {
      await expect(card.getByRole("region", { name: "Stops" }).getByRole("listitem").nth(1)).toBeVisible();
      await expect(card.getByRole("region", { name: "Totals" })).toContainText(/\d km/);
      await expect(card.getByRole("region", { name: "Totals" })).toContainText(/Longest leg: .+ to .+, \d+ h/);
      await expect(card.getByRole("img", { name: /^Map of the route: Antwerp, / })).toBeVisible();
    }
    for (const it of await api.itineraries(tripId)) {
      expect(it.violations.filter((v) => v.severity === "error"), it.name).toEqual([]);
    }
  });

  await test.step('copy "Southern Coasts" as "Our mix"', async () => {
    await page.getByRole("button", { name: "Actions for Southern Coasts" }).click();
    await page.getByRole("menuitem", { name: "Copy" }).click();
    const dialog = page.getByRole("dialog", { name: "Copy itinerary" });
    await dialog.getByRole("textbox", { name: "Name of the copy" }).fill("Our mix");
    await dialog.getByRole("button", { name: "Copy" }).click();
    await expect(page.getByRole("article", { name: "Our mix" })).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(5);
  });

  await test.step("on Mix, swap a stop in from another option and make the nights work", async () => {
    await page.getByRole("navigation", { name: "Route" }).getByRole("link", { name: "Mix" }).click();
    const mix = page.getByRole("region", { name: "Our mix", exact: true });
    const slow = page.getByRole("region", { name: "Slow Heart of England", exact: true });
    const campden = (await api.itinerary(tripId, "Slow Heart of England")).stops.find((s) => s.placeName === "Chipping Campden")!;

    // Chipping Campden (4 nights) moves from "Slow Heart of England" into "Our mix", before Rye.
    await slow.getByRole("button", { name: "Actions for Chipping Campden" }).click();
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    const moveTo = page.getByRole("dialog", { name: "Move Chipping Campden to…" });
    await moveTo.getByRole("combobox", { name: "Itinerary" }).selectOption({ label: "Our mix" });
    await moveTo.getByRole("combobox", { name: "Where" }).selectOption({ label: "Before Rye" });
    await moveTo.getByRole("button", { name: "Move" }).click();
    await expect(mix.getByRole("listitem", { name: "Chipping Campden" })).toBeVisible();
    await expect(slow.getByRole("listitem", { name: "Chipping Campden" })).toHaveCount(0);

    // The same stop, not a new one: same id, now in "Our mix".
    await expect.poll(async () => (await findStop(api, tripId, campden.id))?.itinerary).toBe("Our mix");
    expect(await findStop(api, tripId, campden.id)).toMatchObject({ position: 7, stop: { nights: 4 } });

    // 25 nights now: Oxford (3 nights) goes, and one night less in Chipping Campden makes 21.
    await expect(mix.getByRole("region", { name: "Totals of Our mix" })).toContainText("25 of 21 nights");
    await mix.getByRole("button", { name: "Actions for Oxford" }).click();
    await page.getByRole("menuitem", { name: "Remove…" }).click();
    await page.getByRole("alertdialog", { name: "Remove Oxford?" }).getByRole("button", { name: "Remove" }).click();
    await expect(mix.getByRole("listitem", { name: "Oxford" })).toHaveCount(0);
    await mix.getByRole("group", { name: "Nights in Chipping Campden" }).getByRole("button", { name: "One night less in Chipping Campden" }).click();
    await expect(mix.getByRole("region", { name: "Totals of Our mix" })).toContainText("21 of 21 nights");
    await expect.poll(async () => (await findStop(api, tripId, campden.id))?.stop.nights).toBe(3);

    // The legs follow the new order: Lyme Regis → Chipping Campden → Rye, with figures.
    const campdenRow = mix.getByRole("listitem", { name: "Chipping Campden" });
    await expect(campdenRow.getByText("Drive from Lyme Regis to Chipping Campden:").locator("..")).toContainText(/\d+ h \d+ · \d+ km|\d+ min · \d+ km/);
    const ryeRow = mix.getByRole("listitem", { name: "Rye" });
    await expect(ryeRow.getByText("Drive from Chipping Campden to Rye:").locator("..")).toContainText(/\d+ h \d+ · \d+ km/);
    const ours = await api.itinerary(tripId, "Our mix");
    expect(ours.stops.map((s) => s.placeName)).toEqual([
      "Canterbury", "Brighton", "Bath", "Dartmouth", "St Ives", "Lyme Regis", "Chipping Campden", "Rye",
    ]);
    expect(ours.summary.legs.map((l) => `${l.fromName}→${l.toName}`)).toContain("Lyme Regis→Chipping Campden");
  });

  await test.step('choose "Our mix" on Compare: only one is chosen', async () => {
    await page.getByRole("navigation", { name: "Route" }).getByRole("link", { name: "Compare" }).click();
    await page.getByRole("article", { name: "Grand North" }).getByRole("button", { name: "Choose this route" }).click();
    await expect(page.getByRole("article", { name: "Grand North" })).toContainText("Chosen");
    await page.getByRole("article", { name: "Our mix" }).getByRole("button", { name: "Choose this route" }).click();
    await expect(page.getByRole("article", { name: "Our mix" })).toContainText("This is the route you will travel.");
    await expect(page.getByText("This is the route you will travel.")).toHaveCount(1);
    await expect(page.getByRole("article", { name: "Grand North" }).getByRole("button", { name: "Choose this route" })).toBeVisible();
    await expect.poll(async () => (await api.itineraries(tripId)).filter((it) => it.chosen).map((it) => it.name)).toEqual(["Our mix"]);
  });

  await test.step('ask the assistant for "ideas for Bath": change lines with Undo', async () => {
    const panel = await openAssistant(page);
    await send(panel, "Can you find some ideas for Bath?");
    await reply(panel, 'two ideas to Bath in "Our mix"');
    const changes = panel.getByRole("group", { name: /^Change: Added the idea/ });
    await expect(changes).toHaveCount(2);
    await expect(panel.getByRole("button", { name: 'Undo: Added the idea "The Roman Baths, Bath" to Bath in "Our mix"' })).toBeVisible();
    await expect(panel.getByRole("button", { name: 'Undo: Added the idea "Thermae Bath Spa" to Bath in "Our mix"' })).toBeVisible();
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
    await panel.getByRole("button", { name: 'Undo: Added the idea "Thermae Bath Spa" to Bath in "Our mix"' }).click();
    await expect(panel.getByRole("group", { name: 'Change: Added the idea "Thermae Bath Spa" to Bath in "Our mix"' })).toContainText("Undone");
    await closeAssistant(page);
    const ideas = page.getByRole("list", { name: "Ideas for Bath" });
    await expect(ideas.getByRole("listitem")).toHaveCount(1);
    await expect(ideas).toContainText("The Roman Baths, Bath");
    await expect(ideas).not.toContainText("Thermae Bath Spa");
  });

  await api.dispose();
});

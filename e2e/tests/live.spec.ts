// Live updates between two people: each has their own browser (context),
// name and phone, both on the same trip. What one changes, by hand or
// through the assistant, shows on the other's screen within two seconds,
// without a reload; a change from elsewhere (the API, another program) also
// comes with a quiet notice.
import type { Page } from "@playwright/test";
import { Api, expect, findStop, newPerson, test } from "./support";

/** Seen on the other screen within this long, once the server has the change. */
const LIVE = { timeout: 2_000 };

let api: Api;
test.beforeEach(async () => {
  api = await Api.as("Setup");
});
test.afterEach(async () => {
  await api.dispose();
});

/** Both people on the same page of the trip. */
async function both(pages: Page[], path: string): Promise<void> {
  for (const page of pages) await page.goto(path);
}

test("a change by one person shows for the other without a reload", async ({ browser }) => {
  const tripId = await api.ukTrip("Live between two people");
  const anna = await newPerson(browser, "Anna");
  const ben = await newPerson(browser, "Ben");
  const slowName = "Slow Heart of England";
  const slow = (await api.itinerary(tripId, slowName)).stops;
  const rye = slow.find((s) => s.placeName === "Rye")!;
  const oxford = slow.find((s) => s.placeName === "Oxford")!;

  await both([anna.page, ben.page], `/trips/${tripId}/route/mix`);
  const annaSlow = anna.page.getByRole("region", { name: slowName, exact: true });
  const benSlow = ben.page.getByRole("region", { name: slowName, exact: true });
  await expect(benSlow.getByRole("group", { name: "Nights in Rye" })).toContainText("3 nights");

  await test.step("nights: Anna taps one night more in Rye", async () => {
    await annaSlow.getByRole("button", { name: "One night more in Rye" }).click();
    await expect.poll(async () => (await findStop(api, tripId, rye.id))?.stop.nights).toBe(4);
    await expect(benSlow.getByRole("group", { name: "Nights in Rye" })).toContainText("4 nights", LIVE);
  });

  await test.step("a stop move: Anna moves Oxford up", async () => {
    await annaSlow.getByRole("button", { name: "Actions for Oxford" }).click();
    await anna.page.getByRole("menuitem", { name: "Move up" }).click();
    await expect.poll(async () => (await findStop(api, tripId, oxford.id))?.position).toBe(0);
    await expect(benSlow.getByRole("list", { name: `Stops of ${slowName}` }).locator(":scope > li").first()).toHaveAttribute(
      "aria-label",
      "Oxford",
      LIVE,
    );
  });

  await test.step("choosing: Anna chooses Grand North on Compare", async () => {
    await both([anna.page, ben.page], `/trips/${tripId}/route/compare`);
    await anna.page.getByRole("article", { name: "Grand North" }).getByRole("button", { name: "Choose this route" }).click();
    await expect.poll(async () => (await api.itineraries(tripId)).find((it) => it.chosen)?.name).toBe("Grand North");
    await expect(ben.page.getByRole("article", { name: "Grand North" })).toContainText("This is the route you will travel.", LIVE);
    // Ben is told who changed what; Anna, who made the change, is not.
    await expect(ben.page.getByRole("status").filter({ hasText: 'Chose "Grand North"' })).toBeVisible();
    await expect(anna.page.getByRole("status").filter({ hasText: 'Chose "Grand North"' })).toHaveCount(0);
  });

  await test.step("the assistant: Anna asks for ideas for Bath, Ben sees them on Bath's page", async () => {
    const bath = (await api.itinerary(tripId, "Southern Coasts")).stops.find((s) => s.placeName === "Bath")!;
    // The assistant works on the chosen itinerary; make it the one with Bath.
    await api.choose((await api.itinerary(tripId, "Southern Coasts")).id);
    await ben.page.goto(`/trips/${tripId}/route/stops/${bath.id}`);
    const benIdeas = ben.page.getByRole("list", { name: "Ideas for Bath" });
    await expect(ben.page.getByRole("heading", { level: 2, name: "Bath" })).toBeVisible();
    await expect(benIdeas).toHaveCount(0);

    await anna.page.getByRole("button", { name: "Assistant", exact: true }).click();
    const panel = anna.page.getByRole("dialog", { name: "Assistant" });
    await panel.getByRole("textbox", { name: "Message" }).fill("ideas for Bath");
    await panel.getByRole("button", { name: "Send" }).click();
    await expect(panel.getByRole("group", { name: /^Change: Added the idea/ })).toHaveCount(2, { timeout: 10_000 });
    await expect.poll(async () => (await findStop(api, tripId, bath.id))?.stop.ideas.length).toBe(2);
    await expect(benIdeas.getByRole("listitem")).toHaveCount(2, LIVE);
  });

  await anna.context.close();
  await ben.context.close();
});

test("a change through the API shows on Compare with a quiet notice", async ({ browser }) => {
  const tripId = await api.ukTrip("Live from elsewhere");
  const ben = await newPerson(browser, "Ben");
  await ben.page.goto(`/trips/${tripId}/route/compare`);
  await expect(ben.page.getByRole("article")).toHaveCount(4);

  const robot = await Api.as("Robot");
  const coasts = await api.itinerary(tripId, "Southern Coasts");
  await robot.copy(coasts.id, "Robot's copy");
  await expect(ben.page.getByRole("article", { name: "Robot's copy" })).toBeVisible(LIVE);
  await expect(ben.page.getByRole("article")).toHaveCount(5);
  await expect(ben.page.getByRole("status").filter({ hasText: `Copied "Southern Coasts" as "Robot's copy"` })).toBeVisible();

  await robot.dispose();
  await ben.context.close();
});

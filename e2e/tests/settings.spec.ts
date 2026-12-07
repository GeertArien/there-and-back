// The Settings page: one page (not a sheet) opened from the trip's gear and
// from the trips, whose back link returns to where it was opened; your name
// there is the actor of your next change; a wrong token is refused in a
// sentence; and /settings/ai lands on the AI section. Settings → AI itself is
// covered by ai-settings.spec.ts.
import { request, type Page } from "@playwright/test";
import { BASE_URL, TOKEN } from "../env";
import { Api, expect, signIn, test } from "./support";

const settingsHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Settings" });
const back = (page: Page) => page.getByRole("link", { name: "Back" });

/** The trip's change log through the REST API, newest first. */
async function changes(tripId: string): Promise<Array<{ action: string; actor: { kind: string; label: string } }>> {
  const ctx = await request.newContext({ baseURL: `${BASE_URL}/api/`, extraHTTPHeaders: { Authorization: `Bearer ${TOKEN}` } });
  const response = await ctx.get(`trips/${tripId}/changes`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { changes: Array<{ action: string; actor: { kind: string; label: string } }> };
  await ctx.dispose();
  return body.changes;
}

test("the gear opens the Settings page, and back returns to where you were", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.createTrip("Settings and back");
  await signIn(context, "Anna");
  const itineraries = `/trips/${tripId}/route/itineraries`;

  await test.step("from a trip's section: a page, not a dialog", async () => {
    await page.goto(itineraries);
    await expect(page.getByRole("heading", { level: 2, name: "Itineraries" })).toBeAttached();
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(settingsHeading(page)).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const name of ["You", "Access", "AI"]) {
      await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
    }
    await back(page).click();
    await expect(page).toHaveURL(new RegExp(`${itineraries}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Settings and back" })).toBeVisible();
  });

  await test.step("a reload on Settings keeps the way back", async () => {
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(settingsHeading(page)).toBeVisible();
    await page.reload();
    await expect(settingsHeading(page)).toBeVisible();
    await back(page).click();
    await expect(page).toHaveURL(new RegExp(`${itineraries}$`));
  });

  await test.step("from the trips: back to the trips", async () => {
    await page.goto("/trips");
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(settingsHeading(page)).toBeVisible();
    await back(page).click();
    await expect(page).toHaveURL(/\/trips$/);
    await expect(page.getByRole("button", { name: "New trip" })).toBeVisible();
  });

  await test.step("a direct visit: back goes to the trips", async () => {
    await page.goto("/settings");
    await expect(settingsHeading(page)).toBeVisible();
    await back(page).click();
    await expect(page).toHaveURL(/\/trips$/);
  });
  await api.dispose();
});

test("a new name is the actor of your next change", async ({ page, context }) => {
  await signIn(context, "Anna");
  await page.goto("/trips");
  await page.getByRole("link", { name: "Settings", exact: true }).click();

  const name = page.getByRole("textbox", { name: "Your name" });
  await expect(name).toHaveValue("Anna");
  await name.fill("Annabel");
  await page.getByRole("region", { name: "You" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your name is saved" })).toBeVisible();
  await back(page).click();

  await page.getByRole("button", { name: "New trip" }).click();
  await page.getByRole("textbox", { name: "Title of the new trip" }).fill("Renamed");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/trips\/[^/]+\/route\/brief$/);
  const tripId = new URL(page.url()).pathname.split("/")[2]!;
  const [latest] = await changes(tripId);
  expect(latest).toMatchObject({ action: "create_trip", actor: { kind: "person", label: "Annabel" } });

  // Kept on this device: still the new name after a reload.
  await page.goto("/settings");
  await expect(page.getByRole("textbox", { name: "Your name" })).toHaveValue("Annabel");
});

test("a wrong token is refused in a sentence; the right one is accepted", async ({ page, context }) => {
  await signIn(context, "Anna");
  await page.goto("/settings");
  const access = page.getByRole("region", { name: "Access" });
  const token = access.getByLabel("Access token");
  await expect(token).toHaveAttribute("type", "password");

  await token.fill("not-the-token");
  await access.getByRole("button", { name: "Save" }).click();
  await expect(access.getByRole("alert")).toHaveText("The server refused this token. The saved one is still in use.");
  // Refused here, not saved: no token prompt over the page, and a reload still gets in.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { level: 2, name: "AI" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a provider" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await token.fill(TOKEN);
  await access.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The server accepts this token" })).toBeVisible();
  await expect(access.getByRole("alert")).toHaveCount(0);
});

test("/settings/ai lands on the AI section, its heading focused", async ({ page, context }) => {
  await signIn(context, "Anna");
  await page.goto("/settings/ai");
  const heading = page.getByRole("heading", { level: 2, name: "AI" });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(settingsHeading(page)).toBeVisible();
});

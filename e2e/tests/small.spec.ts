// The small things: a wrong token, and a reload (or a shared link) that
// lands on the same page. The assistant's "not set up" state is covered by
// the web app's unit tests.
import { TOKEN } from "../env";
import { Api, expect, signIn, test } from "./support";

test("a wrong token: the sheet asks for it again, and the right one gets in", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/trips");
  const welcome = page.getByRole("dialog", { name: "Welcome" });
  await welcome.getByRole("textbox", { name: "Your name" }).fill("Anna");
  await welcome.getByLabel("Access token").fill("not-the-token");
  await welcome.getByRole("button", { name: "Save" }).click();

  // Refused again: now the sheet is about the token, and cannot be dismissed.
  const sheet = page.getByRole("dialog", { name: "Access token" });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("The server did not accept the saved token.");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("textbox", { name: "Your name" })).toHaveValue("Anna");

  await sheet.getByLabel("Access token").fill(TOKEN);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: "New trip" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a reload keeps the page: stop, itinerary, leg and place pages open straight from their links; old sections redirect", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Deep links");
  const bath = (await api.itinerary(tripId, "Southern Coasts")).stops.find((s) => s.placeName === "Bath")!;
  await signIn(context, "Anna");

  // Straight onto the stop's page: the server answers the app for any path outside /api.
  await page.goto(`/trips/${tripId}/route/stops/${bath.id}`);
  await expect(page.getByRole("heading", { level: 2, name: "Bath" })).toBeVisible();
  await expect(page.getByText(/^Stop \d+ of \d+ in “Southern Coasts” · 2 nights$/)).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { level: 2, name: "Bath" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/trips/${tripId}/route/stops/${bath.id}$`));

  // An itinerary's page, also while editing (kept in the page's history entry), and a leg's page.
  const slow = await api.itinerary(tripId, "Slow Heart of England");
  await page.goto(`/trips/${tripId}/route/itineraries/${slow.id}`);
  await expect(page.getByRole("heading", { level: 2, name: "Slow Heart of England" })).toBeVisible();
  await page.getByRole("button", { name: "Edit stops" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Drag Oxford" })).toBeVisible();
  await page.goto(`/trips/${tripId}/route/itineraries/${slow.id}/legs/0`);
  await expect(page.getByRole("heading", { level: 2, name: "Antwerp to Rye" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Slow Heart of England" })).toBeVisible();

  // A place's page.
  await page.goto(`/trips/${tripId}/route/places/${bath.placeId}`);
  await expect(page.getByRole("heading", { level: 2, name: "Bath" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 3, name: "Comments" })).toBeVisible();

  // The sections that moved: Compare, then Options, is called Itineraries, and Mix is gone.
  for (const old of ["compare", "options", "mix?hide=x"]) {
    await page.goto(`/trips/${tripId}/route/${old}`);
    await expect(page).toHaveURL(new RegExp(`/trips/${tripId}/route/itineraries$`));
    await expect(page.getByRole("article")).toHaveCount(4);
  }
  await expect(page.getByRole("navigation", { name: "Route" }).getByRole("link")).toHaveText(["Brief", "Itineraries", "Places"]);
  await api.dispose();
});

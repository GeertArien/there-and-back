// The quiet notices for changes made elsewhere: at most three, identical
// ones in a row as one, and never over the assistant's message box or a
// bottom sheet's action.
import type { Locator, Page } from "@playwright/test";
import { Api, expect, newPerson, test } from "./support";

/** `a` ends above where `b` begins. */
async function above(a: Locator, b: Locator): Promise<void> {
  const top = (await b.boundingBox())!.y;
  await expect.poll(async () => {
    const box = await a.boundingBox();
    return box ? box.y + box.height : Number.POSITIVE_INFINITY;
  }).toBeLessThanOrEqual(top);
}

const toasts = (page: Page) => page.getByRole("status").filter({ hasText: /^Copied / });

test("toasts: at most three, repeats collapse, clear of the message box and a sheet's action", async ({ browser }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Toasts");
  const robot = await Api.as("Robot");
  const coasts = (await api.itinerary(tripId, "Southern Coasts")).id;
  const ben = await newPerson(browser, "Ben");
  await ben.page.goto(`/trips/${tripId}/route/compare`);
  await expect(ben.page.getByRole("article")).toHaveCount(4);

  await test.step("the same change twice in a row is one toast", async () => {
    await robot.copy(coasts, "Copy A");
    await expect(ben.page.getByRole("article", { name: "Copy A" })).toBeVisible();
    await robot.copy(coasts, "Copy A");
    await expect(ben.page.getByRole("article", { name: "Copy A" })).toHaveCount(2);
    await expect(toasts(ben.page)).toHaveCount(1);
  });

  await test.step("never more than three", async () => {
    for (const name of ["Copy B", "Copy C", "Copy D"]) {
      await robot.copy(coasts, name);
      await expect(ben.page.getByRole("article", { name })).toBeVisible();
    }
    await expect(toasts(ben.page)).toHaveCount(3);
    await expect(toasts(ben.page).first()).toContainText("Copy B");
  });

  await test.step("above the assistant's message box", async () => {
    await ben.page.getByRole("button", { name: "Assistant", exact: true }).click();
    const panel = ben.page.getByRole("dialog", { name: "Assistant" });
    const box = panel.getByRole("textbox", { name: "Message" });
    await expect(box).toBeVisible();
    await robot.copy(coasts, "Copy E");
    await expect(toasts(ben.page).filter({ hasText: "Copy E" })).toBeVisible();
    await above(toasts(ben.page).last(), box);
    await ben.page.getByRole("button", { name: "Close the assistant" }).click();
  });

  await test.step("above a sheet and its action", async () => {
    await ben.page.goto(`/trips/${tripId}/route/mix`);
    const slow = ben.page.getByRole("region", { name: "Slow Heart of England", exact: true });
    await slow.getByRole("button", { name: "Actions for Oxford" }).click();
    await ben.page.getByRole("menuitem", { name: "Move to…" }).click();
    const sheet = ben.page.getByRole("dialog", { name: "Move Oxford to…" });
    await expect(sheet.getByRole("button", { name: "Move" })).toBeVisible();
    await robot.copy(coasts, "Copy F");
    await expect(toasts(ben.page).filter({ hasText: "Copy F" })).toBeVisible();
    await above(toasts(ben.page).last(), sheet);
  });

  await robot.dispose();
  await api.dispose();
  await ben.context.close();
});

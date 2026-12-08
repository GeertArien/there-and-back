// Places (decision 48): a place is shared by every itinerary that uses it.
// The Places tab lists them, starred first; a place's page is where its
// star, description, ideas and comments are changed (decision 49), and a
// stop's page shows them to read with a way there. The scripted assistant
// stars and comments on places too, with change lines that can be undone.
import { Api, closeAssistant, expect, openAssistant, reply, send, signIn, test } from "./support";
import type { Page } from "@playwright/test";

/** The rows of the Places list, top to bottom. */
const placeRows = (page: Page) => page.getByRole("list", { name: "Places of the trip" }).locator(":scope > li");

async function openPlaces(page: Page, tripId: string): Promise<void> {
  await page.goto(`/trips/${tripId}/route/places`);
  await expect(placeRows(page).first()).toBeVisible();
}

test("a place's page edits the place every itinerary shares; the stop page shows it and leads there", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Shared places");
  // Canterbury is in all four itineraries: one place, four stops.
  const canterbury = (await api.itinerary(tripId, "Southern Coasts")).stops.find((s) => s.placeName === "Canterbury")!;
  expect((await api.place(canterbury.placeId)).usedIn).toHaveLength(4);
  await signIn(context, "Anna");

  await page.goto(`/trips/${tripId}/route/stops/${canterbury.id}`);
  await expect(page.getByRole("heading", { level: 2, name: "Canterbury" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Description" })).toContainText("An easy first drive from the tunnel");
  // The stop page changes nothing of the place: one form for it, on the place's page.
  await expect(page.getByRole("button", { name: "Edit name and description" })).toHaveCount(0);
  await page.getByRole("link", { name: "Open place" }).click();
  await expect(page).toHaveURL(new RegExp(`/route/places/${canterbury.placeId}$`));
  await expect(page.getByText("In 4 itineraries")).toBeVisible();

  await page.getByRole("button", { name: "Edit name and description" }).click();
  const sheet = page.getByRole("dialog", { name: "Canterbury" });
  await expect(sheet).toContainText("Shared by all 4 itineraries that use it");
  await sheet.getByRole("textbox", { name: "Description" }).fill("Cathedral city, an hour from the tunnel.");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("region", { name: "Description" })).toContainText("Cathedral city, an hour from the tunnel.");

  // Every itinerary that goes there shows the new description, and so does the stop page.
  for (const it of await api.itineraries(tripId)) {
    const stop = it.stops.find((s) => s.placeName === "Canterbury")!;
    expect(stop, it.name).toMatchObject({ placeId: canterbury.placeId, description: "Cathedral city, an hour from the tunnel." });
  }
  expect((await api.changes(tripId))[0]!.summary).toBe("Changed the description of Canterbury");
  await page.getByRole("link", { name: "Back" }).click();
  await expect(page.getByRole("region", { name: "Description" })).toContainText("Cathedral city, an hour from the tunnel.");
  await api.dispose();
});

test("Places: starred first; a star set from the list moves the place to the top", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Star from the list");
  await signIn(context, "Anna");
  await openPlaces(page, tripId);

  const names = (await api.places(tripId)).map((p) => p.name);
  await expect(placeRows(page)).toHaveCount(names.length);
  const last = names.at(-1)!;
  await expect(placeRows(page).first()).not.toHaveAccessibleName(last);

  const star = page.getByRole("button", { name: `Star ${last}`, exact: true });
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect(placeRows(page).first()).toHaveAccessibleName(last);
  await expect.poll(async () => (await api.places(tripId))[0]).toMatchObject({ name: last, starred: true });
  const toast = page.getByRole("status").filter({ hasText: `Starred ${last}.` });
  await expect(toast).toBeVisible();

  // A starred place shows a quiet star on the itinerary pages that use it.
  const used = (await api.places(tripId))[0]!.usedIn[0]!;
  await page.goto(`/trips/${tripId}/route/itineraries/${used.itineraryId}`);
  await expect(page.getByRole("listitem", { name: last, exact: true }).getByText("(starred)")).toBeAttached();
  await api.dispose();
});

test("a comment on a place shows in every itinerary that goes there; it can be edited and removed", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Comments");
  await signIn(context, "Anna");
  const [first, second] = (await api.itineraries(tripId)).filter((it) => it.stops.some((s) => s.placeName === "Canterbury"));

  await test.step("Anna comments on Canterbury from the Places list", async () => {
    await openPlaces(page, tripId);
    await page.getByRole("link", { name: "Canterbury", exact: true }).click();
    await page.getByRole("textbox", { name: "Add a comment" }).fill("Book the cathedral rooftop tour.");
    await page.getByRole("button", { name: "Add comment" }).click();
    const comment = page.getByRole("listitem", { name: "Comment by Anna" });
    await expect(comment).toContainText("Book the cathedral rooftop tour.");
    await expect(comment).toContainText("today");
    await expect(page.getByRole("textbox", { name: "Add a comment" })).toHaveValue("");
  });

  for (const it of [first!, second!]) {
    await test.step(`reached from "${it.name}": the stop counts it, the place shows it`, async () => {
      await page.goto(`/trips/${tripId}/route/itineraries/${it.id}`);
      await page.getByRole("link", { name: "Canterbury", exact: true }).click();
      await expect(page.getByText(/^Stop \d+ of \d+ in “/)).toContainText(it.name);
      await expect(page.getByText("1 comment, on the place's page.")).toBeVisible();
      await page.getByRole("link", { name: "Open place" }).click();
      await expect(page.getByRole("listitem", { name: "Comment by Anna" })).toContainText("Book the cathedral rooftop tour.");
    });
  }

  await test.step("edit it: it says edited", async () => {
    await page.getByRole("button", { name: "Actions for the comment by Anna" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await page.getByRole("textbox", { name: "Comment", exact: true }).fill("Book the rooftop tour for the first morning.");
    await page.getByRole("button", { name: "Save" }).click();
    const comment = page.getByRole("listitem", { name: "Comment by Anna" });
    await expect(comment).toContainText("Book the rooftop tour for the first morning.");
    await expect(comment).toContainText("edited");
  });

  await test.step("remove it, and undo that", async () => {
    await page.getByRole("button", { name: "Actions for the comment by Anna" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(page.getByRole("listitem", { name: "Comment by Anna" })).toHaveCount(0);
    await expect(page.getByText("No comments yet.")).toBeVisible();
    await page.getByRole("status").filter({ hasText: "Removed the comment." }).getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("listitem", { name: "Comment by Anna" })).toContainText("Book the rooftop tour for the first morning.");
  });

  const canterbury = first!.stops.find((s) => s.placeName === "Canterbury")!;
  await expect
    .poll(async () => (await api.place(canterbury.placeId)).comments)
    .toEqual([expect.objectContaining({ author: { kind: "person", label: "Anna" }, text: "Book the rooftop tour for the first morning." })]);
  await api.dispose();
});

test("a place no itinerary uses stays listed and can be deleted; a used one cannot; a new one is added once", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Unused places");
  await signIn(context, "Anna");
  // A place only one stop uses; removing that stop leaves it unused.
  const lonely = (await api.places(tripId)).find((p) => p.usedIn.length === 1)!;
  await api.removeStop(lonely.usedIn[0]!.stopId);

  await test.step("it stays in the list, said quietly", async () => {
    await openPlaces(page, tripId);
    const row = placeRows(page).and(page.getByRole("listitem", { name: lonely.name, exact: true }));
    await expect(row).toContainText("Not used in an itinerary");
  });

  await test.step("a used place says why it cannot be deleted", async () => {
    await page.getByRole("link", { name: "Canterbury", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Delete / })).toHaveCount(0);
    await expect(page.getByText(/^Canterbury can be deleted once no itinerary uses it/)).toBeVisible();
    await page.getByRole("link", { name: "Places" }).click();
  });

  await test.step("the unused one is deleted, with Undo", async () => {
    await page.getByRole("link", { name: lonely.name, exact: true }).click();
    await expect(page.getByText("Not used in an itinerary")).toBeVisible();
    await page.getByRole("button", { name: `Delete ${lonely.name}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(page).toHaveURL(new RegExp(`/trips/${tripId}/route/places$`));
    await expect(page.getByRole("listitem", { name: lonely.name, exact: true })).toHaveCount(0);
    await expect.poll(async () => (await api.places(tripId)).some((p) => p.id === lonely.id)).toBe(false);
    await page.getByRole("status").filter({ hasText: `Deleted ${lonely.name}.` }).getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("listitem", { name: lonely.name, exact: true })).toBeVisible();
  });

  await test.step("a new place is added to keep for later; one the trip has opens instead", async () => {
    await page.getByRole("button", { name: "Add a place" }).click();
    let sheet = page.getByRole("dialog", { name: "Add a place" });
    expect((await api.places(tripId)).map((p) => p.name)).not.toContain("Portsmouth");
    await sheet.getByRole("textbox", { name: "Place" }).fill("Portsmouth");
    await sheet.getByRole("button", { name: "Add place" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("heading", { level: 2, name: "Portsmouth" })).toBeVisible();
    await expect(page.getByText("Not used in an itinerary")).toBeVisible();

    await page.getByRole("link", { name: "Places" }).click();
    await page.getByRole("button", { name: "Add a place" }).click();
    sheet = page.getByRole("dialog", { name: "Add a place" });
    await sheet.getByRole("textbox", { name: "Place" }).fill("Canterbury");
    await sheet.getByRole("button", { name: "Add place" }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Canterbury" })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Canterbury is already one of the trip's places." })).toBeVisible();
    expect((await api.places(tripId)).filter((p) => p.name === "Canterbury")).toHaveLength(1);
  });
  await api.dispose();
});

test("the assistant stars a place and comments on it; both can be undone from the chat", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Starred places");
  const bath = (await api.itinerary(tripId, "Southern Coasts")).stops.find((s) => s.placeName === "Bath")!;
  await signIn(context, "Anna");
  await page.goto(`/trips/${tripId}/route/places/${bath.placeId}`);
  await expect(page.getByRole("heading", { level: 2, name: "Bath" })).toBeVisible();

  const panel = await openAssistant(page);
  await send(panel, "Star Bath");
  await reply(panel, "Gave Bath 3 stars (must see).");
  await expect(panel.getByRole("group", { name: "Change: Gave Bath 3 stars" })).toBeVisible();
  await expect.poll(async () => (await api.place(bath.placeId)).stars).toBe(3);

  await send(panel, "comment on Bath: Book the Roman Baths for the first morning.");
  await reply(panel, "I added your comment to Bath.");
  await expect(panel.getByRole("group", { name: "Change: Assistant commented on Bath" })).toBeVisible();
  await expect
    .poll(async () => (await api.place(bath.placeId)).comments)
    .toEqual([expect.objectContaining({ author: { kind: "ai", label: "Assistant" }, text: "Book the Roman Baths for the first morning." })]);

  await panel.getByRole("button", { name: "Undo: Assistant commented on Bath" }).click();
  await expect(panel.getByRole("group", { name: "Change: Assistant commented on Bath" })).toContainText("Undone");
  await expect.poll(async () => (await api.place(bath.placeId)).comments).toEqual([]);
  await panel.getByRole("button", { name: "Undo: Gave Bath 3 stars" }).click();
  await expect.poll(async () => (await api.place(bath.placeId)).stars).toBe(0);
  await closeAssistant(page);

  // The place's page followed along live: the star is off and there are no comments.
  await expect(page.getByRole("button", { name: "Star Bath" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("No comments yet.")).toBeVisible();
  await api.dispose();
});

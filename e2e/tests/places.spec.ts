// Places (decision 48) before their own screens exist: a place is shared by
// every itinerary that uses it. The stop page edits the shared place, and the
// scripted assistant stars and comments on places, with change lines that
// read well and can be undone.
import { Api, closeAssistant, expect, openAssistant, reply, send, signIn, test } from "./support";

test("the stop page edits the place every itinerary shares", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Shared places");
  // Canterbury is in all four options: one place, four stops.
  const canterbury = (await api.itinerary(tripId, "Southern Coasts")).stops.find((s) => s.placeName === "Canterbury")!;
  expect((await api.place(canterbury.placeId)).usedIn).toHaveLength(4);
  await signIn(context, "Anna");

  await page.goto(`/trips/${tripId}/route/stops/${canterbury.id}`);
  await expect(page.getByRole("heading", { level: 2, name: "Canterbury" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Description" })).toContainText("An easy first drive from the tunnel");
  await page.getByRole("button", { name: "Edit name and description" }).click();
  const sheet = page.getByRole("dialog", { name: "Canterbury" });
  await sheet.getByRole("textbox", { name: "Description" }).fill("Cathedral city, an hour from the tunnel.");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("region", { name: "Description" })).toContainText("Cathedral city, an hour from the tunnel.");

  // Every itinerary that goes there shows the new description.
  for (const it of await api.itineraries(tripId)) {
    const stop = it.stops.find((s) => s.placeName === "Canterbury")!;
    expect(stop, it.name).toMatchObject({ placeId: canterbury.placeId, description: "Cathedral city, an hour from the tunnel." });
  }
  expect((await api.changes(tripId))[0]!.summary).toBe("Changed the description of Canterbury");
  await api.dispose();
});

test("the assistant stars a place and comments on it; both can be undone from the chat", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Starred places");
  const bath = (await api.itinerary(tripId, "Southern Coasts")).stops.find((s) => s.placeName === "Bath")!;
  await signIn(context, "Anna");
  await page.goto(`/trips/${tripId}/route/options`);
  await expect(page.getByRole("article")).toHaveCount(4);

  const panel = await openAssistant(page);
  await send(panel, "Star Bath");
  await reply(panel, "Starred Bath.");
  await expect(panel.getByRole("group", { name: "Change: Starred Bath" })).toBeVisible();
  await expect.poll(async () => (await api.place(bath.placeId)).starred).toBe(true);

  await send(panel, "comment on Bath: Book the Roman Baths for the first morning.");
  await reply(panel, "I added your comment to Bath.");
  await expect(panel.getByRole("group", { name: "Change: Assistant commented on Bath" })).toBeVisible();
  await expect
    .poll(async () => (await api.place(bath.placeId)).comments)
    .toEqual([expect.objectContaining({ author: { kind: "ai", label: "Assistant" }, text: "Book the Roman Baths for the first morning." })]);

  await panel.getByRole("button", { name: "Undo: Assistant commented on Bath" }).click();
  await expect(panel.getByRole("group", { name: "Change: Assistant commented on Bath" })).toContainText("Undone");
  await expect.poll(async () => (await api.place(bath.placeId)).comments).toEqual([]);
  await panel.getByRole("button", { name: "Undo: Starred Bath" }).click();
  await expect.poll(async () => (await api.place(bath.placeId)).starred).toBe(false);
  await closeAssistant(page);
  await api.dispose();
});

// Mixing with the assistant: after the options exist, "Mix options" asks
// which two to mix, and the answer gives one new route built from copies of
// their stops. The two originals stay exactly as they were.
import { Api, closeAssistant, expect, openAssistant, reply, send, signIn, test } from "./support";

test("the assistant mixes two options into a new one and leaves them untouched", async ({ page, context }) => {
  const api = await Api.as("Checker");
  const tripId = await api.ukTrip("Mix with the assistant");
  const before = await api.itineraries(tripId);
  await signIn(context, "Anna");
  await page.goto(`/trips/${tripId}/route/itineraries`);
  await expect(page.getByRole("article")).toHaveCount(4);

  await test.step("start Mix options from an empty thread: one question naming the options", async () => {
    const panel = await openAssistant(page);
    for (const name of ["Brief interview", "Generate options", "Mix options"]) {
      await expect(panel.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await panel.getByRole("button", { name: "Mix options", exact: true }).click();
    await reply(panel, "Which two shall I mix");
    await expect(panel.getByRole("log", { name: "Conversation" })).toContainText("Wales and the Marches");
    // In a conversation the three flows stay as quiet actions above the message box.
    await expect(panel.getByRole("group", { name: "Start a flow" }).getByRole("button")).toHaveText([
      "Brief interview",
      "Generate options",
      "Mix options",
    ]);
  });

  await test.step("answer: one change line with Undo, and a summary of what came from where", async () => {
    const panel = page.getByRole("dialog", { name: "Assistant" });
    await send(panel, "Take the coast from Southern Coasts and Wales from Wales and the Marches");
    await reply(panel, "Shall I choose it?");
    const changes = panel.getByRole("group", { name: /^Change: / });
    await expect(changes).toHaveCount(1);
    await expect(changes).toHaveAccessibleName(/^Change: Created "Coast and Wales"/);
    await expect(panel.getByRole("button", { name: /^Undo: Created "Coast and Wales"/ })).toBeVisible();
    await expect(panel.getByRole("log", { name: "Conversation" })).toContainText("From Wales and the Marches: Tenby 3");
    await closeAssistant(page);
  });

  await test.step("a fifth card on Options, with no errors", async () => {
    await expect(page.getByRole("article")).toHaveCount(5);
    const card = page.getByRole("article", { name: "Coast and Wales" });
    await expect(card.getByRole("region", { name: "Totals" })).toContainText(/\d km/);
    const mix = await api.itinerary(tripId, "Coast and Wales");
    expect(mix.summary.totalNights).toBe(21);
    expect(mix.violations.filter((v) => v.severity === "error")).toEqual([]);
  });

  await test.step("through the API: the sources are unchanged and the copies have new ids", async () => {
    const after = await api.itineraries(tripId);
    for (const it of before) expect(withoutLookups(after.find((a) => a.id === it.id)), it.name).toEqual(withoutLookups(it));
    const mix = after.find((it) => it.name === "Coast and Wales")!;
    const sourceStops = before.flatMap((it) => it.stops);
    const sourceIds = new Set(sourceStops.map((s) => s.id));
    expect(mix.stops).toHaveLength(11);
    for (const stop of mix.stops) {
      expect(sourceIds.has(stop.id), stop.placeName).toBe(false);
      expect(stop.itineraryId).toBe(mix.id);
    }
    const southern = before.find((it) => it.name === "Southern Coasts")!.stops.map((s) => s.placeName);
    const wales = before.find((it) => it.name === "Wales and the Marches")!.stops.map((s) => s.placeName);
    for (const stop of mix.stops) expect([...southern, ...wales], stop.placeName).toContain(stop.placeName);
  });

  await api.dispose();
});

/**
 * An itinerary without what background lookups fill in later (a place's
 * region and pictures): they may land between the two reads, and they are
 * not changes to the itinerary.
 */
function withoutLookups<T>(itinerary: T): T {
  return JSON.parse(JSON.stringify(itinerary ?? null, (key, value: unknown) =>
    ["region", "country", "image", "images", "imagesPending"].includes(key) ? undefined : value,
  )) as T;
}

// Pictures of places (decisions 56 and 57), with the fixture provider:
// generated pictures, never the network. A place's page has a slideshow
// with attribution and a menu to choose the cover or hide a picture; the
// cover shows on the Places list and the itinerary cards; an itinerary's
// page has a strip of its places; the trips list a band per trip.
import { Api, expect, signIn, test } from "./support";

test("a place's page: pictures with attribution; hide one and undo; choose a cover and see it elsewhere", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Pictures of Bath");
  const places = await api.placesSettled(tripId);
  const bath = await api.place(places.find((p) => p.name === "Bath")!.id);
  const [first, second] = bath.images!;
  await signIn(context, "Anna");
  await page.goto(`/trips/${tripId}/route/places/${bath.id}`);

  const gallery = page.getByRole("region", { name: "Pictures of Bath" });
  await expect(gallery).toBeVisible();
  const credit = gallery.getByRole("link", { name: first!.credit });
  await expect(credit).toHaveAttribute("href", first!.sourcePageUrl);
  await expect(gallery).toContainText(`1 / ${bath.images!.length}`);

  await test.step("hide the first picture, and undo that", async () => {
    await gallery.getByRole("button", { name: "Picture options for Bath" }).click();
    await page.getByRole("menuitem", { name: "Hide this picture" }).click();
    await expect(gallery).toContainText(`1 / ${bath.images!.length - 1}`);
    await expect.poll(async () => (await api.place(bath.id)).hiddenImages!.map((i) => i.url)).toEqual([first!.url]);
    await page.getByRole("status").filter({ hasText: "Hid a picture of Bath." }).getByRole("button", { name: "Undo" }).click();
    await expect(gallery).toContainText(`1 / ${bath.images!.length}`);
    await expect.poll(async () => (await api.place(bath.id)).hiddenImages).toEqual([]);
  });

  await test.step("the second picture becomes the cover", async () => {
    await gallery.getByRole("button", { name: "Next picture" }).click();
    await expect(gallery).toContainText(`2 / ${bath.images!.length}`);
    await expect(gallery.getByRole("link", { name: second!.credit })).toHaveAttribute("href", second!.sourcePageUrl);
    await gallery.getByRole("button", { name: "Picture options for Bath" }).click();
    await page.getByRole("menuitem", { name: "Use as cover" }).click();
    await expect.poll(async () => (await api.place(bath.id)).coverImageUrl).toBe(second!.url);
    // The cover leads now: the slideshow starts with it.
    await expect(gallery).toContainText(`1 / ${bath.images!.length}`);
    await expect(gallery.getByRole("img").first()).toHaveAttribute("src", second!.url);
  });

  await test.step("on the Places list and the itinerary card", async () => {
    await page.getByRole("link", { name: "Places" }).click();
    const row = page.getByRole("group", { name: "Places of the trip" }).getByRole("listitem", { name: "Bath", exact: true });
    await expect(row.locator("img")).toHaveAttribute("src", second!.thumbUrl);
    await page.getByRole("navigation", { name: "Route" }).getByRole("link", { name: "Itineraries" }).click();
    const card = page.getByRole("article", { name: "Southern Coasts" });
    await expect(card.getByRole("group", { name: "Pictures of Southern Coasts" }).getByRole("img", { name: "Bath" })).toHaveAttribute(
      "src",
      second!.thumbUrl,
    );
  });
  await api.dispose();
});

test("an itinerary's page: a strip of its places' pictures, each opening its stop; the trips list shows a band", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.ukTrip("Pictures on the route");
  await api.placesSettled(tripId);
  const coasts = await api.itinerary(tripId, "Southern Coasts");
  await api.choose(coasts.id);
  await signIn(context, "Anna");

  await page.goto(`/trips/${tripId}/route/itineraries/${coasts.id}`);
  const strip = page.getByRole("list", { name: "Pictures of the places in Southern Coasts" });
  await expect(strip.getByRole("listitem").first()).toHaveAccessibleName(coasts.stops[0]!.placeName);
  const second = coasts.stops[1]!;
  await strip.getByRole("link", { name: second.placeName }).click();
  await expect(page).toHaveURL(new RegExp(`/route/stops/${second.id}$`));
  // The stop's page shows the place's cover, with who made it.
  await expect(page.getByRole("region", { name: `Pictures of ${second.placeName}` }).getByRole("link").first()).toBeVisible();

  await page.goto("/trips");
  const trip = page.getByRole("list", { name: "Trips" }).getByRole("listitem").filter({ hasText: "Pictures on the route" });
  // The chosen itinerary's first four places, in route order.
  await expect(trip.getByRole("img")).toHaveCount(4);
  await expect(trip.getByRole("img").first()).toHaveAccessibleName(coasts.stops[0]!.placeName);
  await api.dispose();
});

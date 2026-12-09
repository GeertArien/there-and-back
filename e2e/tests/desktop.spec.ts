// The wide layout at a laptop's size (the "desktop" project, 1280×800, a
// mouse): no lone Route tab, the itineraries side by side, an itinerary's
// list and map next to each other and linked, the map's markers and popups,
// its scroll rule, and the assistant docked beside the page.
import { Api, expect, openItinerary, signIn, stopList, stopRow, test } from "./support";

const slowName = "Slow Heart of England";
let api: Api;
test.beforeEach(async ({ context }) => {
  api = await Api.as("Setup");
  await signIn(context, "Anna");
});
test.afterEach(async () => {
  await api.dispose();
});

test("no Route tab: the trip's header is followed by Brief, Itineraries and Places", async ({ page }) => {
  const tripId = await api.createTrip("No view tabs");
  await page.goto(`/trips/${tripId}`);
  await expect(page).toHaveURL(new RegExp(`/trips/${tripId}/route/brief$`));
  await expect(page.getByRole("heading", { level: 1, name: "No view tabs" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Views" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Route", exact: true })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Route" }).getByRole("link")).toHaveText(["Brief", "Itineraries", "Places"]);
});

test("Itineraries: the options side by side; a card's map opens its itinerary", async ({ page }) => {
  const tripId = await api.ukTrip("Itineraries grid");
  const slow = await api.itinerary(tripId, slowName);
  await page.goto(`/trips/${tripId}/route/itineraries`);
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(4);

  // Three across at this width, the fourth on the next row.
  const boxes = await Promise.all([0, 1, 2, 3].map(async (i) => (await cards.nth(i).boundingBox())!));
  expect(boxes[1]!.y).toBe(boxes[0]!.y);
  expect(boxes[2]!.y).toBe(boxes[0]!.y);
  expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x + boxes[0]!.width - 1);
  expect(boxes[2]!.x).toBeGreaterThan(boxes[1]!.x + boxes[1]!.width - 1);
  expect(boxes[3]!.y).toBeGreaterThan(boxes[0]!.y);

  const card = page.getByRole("article", { name: slowName });
  await card.getByRole("img", { name: /^Map of the route: Antwerp, / }).click();
  await expect(page).toHaveURL(new RegExp(`/route/itineraries/${slow.id}$`));
  await expect(page.getByRole("heading", { level: 2, name: slowName })).toBeVisible();
});

test("an itinerary's page: the list and the map side by side, pointing at each other", async ({ page }) => {
  const tripId = await api.ukTrip("Itinerary map");
  const slow = await api.itinerary(tripId, slowName);
  const oxford = slow.stops.find((s) => s.placeName === "Oxford")!;
  await openItinerary(page, api, tripId, slowName);
  const map = page.getByRole("img", { name: /^Map of the route: Antwerp, Rye, Oxford/ });
  const marker = page.getByRole("button", { name: /^Stop 2 of 7: Oxford, 3 nights/ });

  await test.step("the map is beside the list, not above it", async () => {
    await expect(marker).toBeVisible();
    const list = (await stopList(page, slowName).boundingBox())!;
    const box = (await map.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(list.x + list.width);
    expect(box.y).toBeLessThan(list.y + list.height);
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Fit the route" })).toBeVisible();
    // The phone's "show on map" is for when the map is not beside the list.
    await expect(page.getByRole("button", { name: "Show Oxford on the map" })).toBeHidden();
  });

  await test.step("a stop's row under the pointer or with focus highlights its marker", async () => {
    await expect(marker).not.toHaveClass(/is-hot/);
    await stopRow(page, slowName, "Oxford").getByRole("link", { name: "Oxford", exact: true }).hover();
    await expect(marker).toHaveClass(/is-hot/);
    await page.mouse.move(5, 400);
    await expect(marker).not.toHaveClass(/is-hot/);
    await stopRow(page, slowName, "Rye").getByRole("link", { name: "Rye", exact: true }).focus();
    await expect(page.getByRole("button", { name: /^Stop 1 of 7: Rye/ })).toHaveClass(/is-hot/);
  });

  await test.step("a marker under the pointer highlights its row", async () => {
    await marker.hover();
    await expect(stopRow(page, slowName, "Oxford")).toHaveAttribute("data-hot", "true");
    await expect(stopRow(page, slowName, "Rye")).not.toHaveAttribute("data-hot", "true");
  });

  await test.step("clicking a marker opens its popup, whose link opens the stop's page", async () => {
    await marker.click();
    const popup = page.locator(".leaflet-popup");
    await expect(popup).toContainText("2. Oxford");
    await expect(popup).toContainText("3 nights");
    await popup.getByRole("link", { name: "Open stop" }).click();
    await expect(page).toHaveURL(new RegExp(`/route/stops/${oxford.id}$`));
    await expect(page.getByRole("heading", { level: 2, name: "Oxford" })).toBeVisible();
    // Back to the itinerary, under its name.
    await page.getByRole("link", { name: slowName }).click();
    await expect(page.getByRole("heading", { level: 2, name: slowName })).toBeVisible();
  });
});

test("the map's scroll rule: the wheel scrolls the page until the map is clicked", async ({ page }) => {
  const tripId = await api.ukTrip("Scroll rule");
  await openItinerary(page, api, tripId, slowName);
  const map = page.getByRole("group", { name: /^Map: arrow keys move it/ });
  await expect(page.getByRole("button", { name: /^Stop 1 of 7: Rye/ })).toBeVisible();
  const box = (await map.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 40);

  await test.step("not activated: the page scrolls, and a hint says how to zoom", async () => {
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
    await expect(page.getByText("Click the map to zoom with the scroll wheel")).toBeVisible();
  });

  await test.step("clicked: the wheel zooms the map and the page stays put", async () => {
    const now = (await map.boundingBox())!;
    await page.mouse.click(now.x + 20, now.y + now.height - 40);
    const zoomOut = page.getByRole("button", { name: "Zoom out" });
    await expect(zoomOut).toBeVisible();
    const scrolled = await page.evaluate(() => window.scrollY);
    // Zooming in moves two markers apart.
    const rye = page.getByRole("button", { name: /^Stop 1 of 7: Rye/ });
    const canterbury = page.getByRole("button", { name: /^Stop 7 of 7: Canterbury/ });
    const apart = async () => {
      const [a, b] = [(await rye.boundingBox())!, (await canterbury.boundingBox())!];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    const before = await apart();
    await page.mouse.move(now.x + now.width / 2, now.y + now.height / 2);
    await page.mouse.wheel(0, -400);
    await expect.poll(apart).toBeGreaterThan(before * 1.3);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  });

  await test.step('"Fit the route" brings the whole route back', async () => {
    await page.getByRole("button", { name: "Fit the route" }).click();
    for (const name of [/^Stop 1 of 7: Rye/, /^Stop 6 of 7: Norwich/, /^Antwerp, start and end/]) {
      await expect(page.getByRole("button", { name })).toBeInViewport();
    }
  });
});

test("the assistant sits beside the page, and the page stays usable", async ({ page }) => {
  const tripId = await api.ukTrip("Docked assistant");
  await openItinerary(page, api, tripId, slowName);
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Assistant" });
  await expect(panel).toBeVisible();

  const main = (await page.getByRole("main").boundingBox())!;
  const side = (await panel.boundingBox())!;
  expect(side.x).toBeGreaterThanOrEqual(main.x + main.width - 1);
  expect(side.height).toBeGreaterThan(700);
  // Nothing covers the page: the list and the map stay where they can be used.
  await expect(page.getByRole("button", { name: /^Stop 2 of 7: Oxford/ })).toBeVisible();
  await page.getByRole("button", { name: /^Stop 2 of 7: Oxford/ }).click();
  await expect(page.locator(".leaflet-popup")).toContainText("2. Oxford");
  await expect(panel).toBeVisible();

  // A link on the page opens the next page with the assistant still beside it.
  await stopRow(page, slowName, "Oxford").getByRole("link", { name: "Oxford", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Oxford" })).toBeVisible();
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Close the assistant" }).click();
  await expect(panel).toBeHidden();
  const wide = (await page.getByRole("main").boundingBox())!;
  expect(wide.width).toBeGreaterThan(main.width);
});

test("pictures and groups on a wide page: the strip over both columns, a group's places lit on the map, the slideshow by keyboard", async ({ page }) => {
  const tripId = await api.ukTrip("Wide pictures");
  const places = await api.placesSettled(tripId);

  await test.step("an itinerary: the strip above the list and the map, the map still in view", async () => {
    await openItinerary(page, api, tripId, slowName);
    const strip = (await page.getByRole("list", { name: `Pictures of the places in ${slowName}` }).boundingBox())!;
    const map = (await page.locator(".leaflet-container").first().boundingBox())!;
    const list = (await stopList(page, slowName).boundingBox())!;
    expect(strip.y + strip.height).toBeLessThanOrEqual(map.y);
    expect(strip.y + strip.height).toBeLessThanOrEqual(list.y);
    expect(map.y).toBeLessThan(800);
  });

  await test.step("Places: pointing at a region's heading lights up its places on the map", async () => {
    await page.goto(`/trips/${tripId}/route/places`);
    await expect(page.locator(".leaflet-marker-icon").first()).toBeVisible();
    await page.getByRole("heading", { level: 3, name: "Wales" }).hover();
    await expect(page.locator(".leaflet-marker-icon.is-hot")).toHaveCount(places.filter((p) => p.region === "Wales").length);
    await page.mouse.move(5, 5);
    await expect(page.locator(".leaflet-marker-icon.is-hot")).toHaveCount(0);
  });

  await test.step("a place's slideshow: arrows on the picture and the arrow keys", async () => {
    const bath = await api.place(places.find((p) => p.name === "Bath")!.id);
    await page.goto(`/trips/${tripId}/route/places/${bath.id}`);
    const gallery = page.getByRole("region", { name: "Pictures of Bath" });
    await expect(gallery).toContainText(`1 / ${bath.images!.length}`);
    await gallery.getByRole("button", { name: "Next picture" }).click();
    await expect(gallery).toContainText(`2 / ${bath.images!.length}`);
    await page.keyboard.press("ArrowRight");
    await expect(gallery).toContainText(`3 / ${bath.images!.length}`);
    await expect(gallery.getByRole("link", { name: bath.images![2]!.credit })).toHaveAttribute("href", bath.images![2]!.sourcePageUrl);
    await page.keyboard.press("ArrowLeft");
    await expect(gallery).toContainText(`2 / ${bath.images!.length}`);
  });
});

test("conversations beside the page: the thread and the list fit the side panel; one about this itinerary comes first", async ({ page }) => {
  const tripId = await api.ukTrip("Docked conversations");
  await openItinerary(page, api, tripId, slowName);
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Assistant" });
  await expect(panel.getByText(`Looking at: ${slowName}`)).toBeVisible();
  await panel.getByRole("textbox", { name: "Message" }).fill("Star Bath");
  await panel.getByRole("button", { name: "Send" }).click();
  const log = panel.getByRole("log", { name: "Conversation" });
  await expect(log).toContainText("Gave Bath 3 stars (must see).", { timeout: 15_000 });
  await expect(log).toHaveAttribute("aria-busy", "false");
  await expect(panel.getByRole("heading", { name: "Star Bath" })).toBeVisible();

  // The list, in the same panel, with a new conversation about the itinerary on screen.
  await panel.getByRole("button", { name: "Conversations", exact: true }).click();
  await panel.getByRole("button", { name: "New conversation about this itinerary" }).click();
  await expect(panel.getByText(`About ${slowName}`, { exact: true })).toBeVisible();
  await panel.getByRole("textbox", { name: "Message" }).fill("How long is the longest drive?");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(log).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
  await expect(panel.getByRole("heading", { name: "How long is the longest drive?" })).toBeVisible();

  await panel.getByRole("button", { name: "Conversations", exact: true }).click();
  const about = panel.getByRole("region", { name: `About ${slowName}` });
  await expect(about.getByRole("button")).toHaveText([/How long is the longest drive\?/]);
  await expect(panel.getByRole("region", { name: "Other conversations" }).getByRole("button")).toHaveText([/Star Bath/]);

  // Everything sits inside the panel, beside a page that stays in use.
  const main = (await page.getByRole("main").boundingBox())!;
  const side = (await panel.boundingBox())!;
  expect(side.x).toBeGreaterThanOrEqual(main.x + main.width - 1);
  for (const row of await panel.getByRole("region").getByRole("button").all()) {
    const box = (await row.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(side.x);
    expect(box.x + box.width).toBeLessThanOrEqual(side.x + side.width + 1);
  }
  await expect(page.getByRole("button", { name: /^Stop 2 of 7: Oxford/ })).toBeVisible();

  // Back to the first one.
  await panel.getByRole("region", { name: "Other conversations" }).getByRole("button").click();
  await expect(panel.getByRole("heading", { name: "Star Bath" })).toBeVisible();
  await expect(log).toContainText("Gave Bath 3 stars (must see).");
});

test("a chosen ferry on the wide page: its own line, lit with its row both ways, its popup and its leg", async ({ page }) => {
  const tripId = await api.scotlandTrip("Ferry on the map");
  const id = await api.copy((await api.itinerary(tripId, "By car")).id, "By ferry");
  const out = "DFDS IJmuiden – Newcastle";
  await api.addConnection(id, {
    from: { placeName: "IJmuiden ferry terminal", lat: 52.4631, lon: 4.58587 },
    to: { placeName: "North Shields ferry terminal", lat: 54.99227, lon: -1.45347 },
    mode: "ferry",
    name: out,
    durationMinutes: 975,
    nightsOnBoard: 1,
    position: 0,
  });
  await openItinerary(page, api, tripId, "By ferry");
  const row = page.getByRole("listitem", { name: `Ferry: ${out}`, exact: true });
  const line = page.locator("path.map-connection-hit");
  await expect(line).toHaveCount(1);

  await test.step("the row under the pointer lights up both its ends on the map", async () => {
    await row.getByRole("link", { name: out }).hover();
    await expect(page.locator(".leaflet-marker-icon.is-hot")).toHaveCount(2);
    await page.mouse.move(5, 400);
    await expect(page.locator(".leaflet-marker-icon.is-hot")).toHaveCount(0);
  });

  await test.step("the line under the pointer lights up its row", async () => {
    await line.hover();
    await expect(row).toHaveAttribute("data-hot", "true");
  });

  await test.step("a click on the line: the popup, and Open leg", async () => {
    await line.click();
    const popup = page.locator(".leaflet-popup");
    await expect(popup).toContainText(`Ferry: ${out}`);
    await expect(popup).toContainText("IJmuiden ferry terminal → North Shields ferry terminal");
    await popup.getByRole("link", { name: "Open leg" }).click();
    await expect(page).toHaveURL(/\/legs\/1$/);
    await expect(page.getByRole("heading", { level: 2, name: "IJmuiden ferry terminal to North Shields ferry terminal" })).toBeVisible();
    await expect(page.getByText("16 h 15, as entered")).toBeVisible();
  });
});

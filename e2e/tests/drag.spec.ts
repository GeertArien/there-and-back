// Dragging stops on Mix with real pointer input: a mouse (page.mouse, in
// small steps, as a hand would move) and a finger (touch events through the
// Chrome DevTools Protocol, since Playwright has no touch-move of its own).
// What counts is what the server stored, read back through the REST API.
import type { CDPSession, Locator, Page } from "@playwright/test";
import { Api, expect, findStop, placesOf, signIn, test } from "./support";

const center = async (target: Locator) => {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Mix with only these two itineraries shown (the rest hidden through the URL, as the "Shown" toggles do). */
async function openMix(page: Page, api: Api, tripId: string, show: [string, string]): Promise<void> {
  const hide = (await api.itineraries(tripId)).filter((it) => !show.includes(it.name)).map((it) => it.id);
  await page.goto(`/trips/${tripId}/route/mix?hide=${hide.join(",")}`);
  for (const name of show) await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
}

/** A finger on the screen, through CDP: down, a slow move, up. */
class Finger {
  constructor(private readonly cdp: CDPSession) {}
  private at = { x: 0, y: 0 };
  private touch(type: "touchStart" | "touchMove" | "touchEnd", x: number, y: number) {
    return this.cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: Math.round(x), y: Math.round(y), id: 1 }],
    });
  }
  async down(x: number, y: number) {
    this.at = { x, y };
    await this.touch("touchStart", x, y);
  }
  async move(x: number, y: number, steps: number) {
    const from = this.at;
    for (let i = 1; i <= steps; i++) {
      await this.touch("touchMove", from.x + ((x - from.x) * i) / steps, from.y + ((y - from.y) * i) / steps);
    }
    this.at = { x, y };
  }
  async up() {
    await this.touch("touchEnd", this.at.x, this.at.y);
  }
}

test.describe("dragging stops on Mix", () => {
  let api: Api;
  test.beforeEach(async ({ context }) => {
    api = await Api.as("Setup");
    await signIn(context, "Anna");
  });
  test.afterEach(async () => {
    await api.dispose();
  });

  test("with a mouse, within an itinerary and into another one", async ({ page }) => {
    const tripId = await api.ukTrip("Drag with a mouse");
    await openMix(page, api, tripId, ["Slow Heart of England", "Southern Coasts"]);
    const slow = page.getByRole("region", { name: "Slow Heart of England", exact: true });
    const coasts = page.getByRole("region", { name: "Southern Coasts", exact: true });
    const oxford = (await api.itinerary(tripId, "Slow Heart of England")).stops.find((s) => s.placeName === "Oxford")!;

    // Within: Oxford (stop 2) below Chipping Campden (stop 3).
    const handle = await center(slow.getByRole("button", { name: "Drag Oxford" }));
    // Moved by the distance between the two rows, so the stop lands where the other one was.
    const by = (await center(slow.getByRole("listitem", { name: "Chipping Campden" }))).y - (await center(slow.getByRole("listitem", { name: "Oxford" }))).y;
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x, handle.y + 10, { steps: 4 });
    await page.mouse.move(handle.x, handle.y + by, { steps: 12 });
    await page.mouse.up();
    await expect
      .poll(() => placesOf(api, tripId, "Slow Heart of England"))
      .toEqual(["Rye", "Chipping Campden", "Oxford", "Stratford-upon-Avon", "Cambridge", "Norwich", "Canterbury"]);
    expect(await findStop(api, tripId, oxford.id)).toMatchObject({ itinerary: "Slow Heart of England", position: 2 });

    // Between: Norwich from "Slow Heart of England" into "Southern Coasts", the
    // column that peeks in from the right. The strip scrolls along while the
    // stop is held at its edge; it is let go once it shows in the other list.
    const norwich = (await api.itinerary(tripId, "Slow Heart of England")).stops.find((s) => s.placeName === "Norwich")!;
    await slow.getByRole("button", { name: "Drag Norwich" }).scrollIntoViewIfNeeded();
    const from = await center(slow.getByRole("button", { name: "Drag Norwich" }));
    const edge = (await coasts.boundingBox())!;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 10, from.y, { steps: 4 });
    await page.mouse.move(edge.x + 20, from.y, { steps: 15 });
    await expect(coasts.getByRole("listitem", { name: "Norwich" })).toBeAttached();
    await page.mouse.up();

    await expect.poll(async () => (await findStop(api, tripId, norwich.id))?.itinerary).toBe("Southern Coasts");
    expect(await placesOf(api, tripId, "Slow Heart of England")).not.toContain("Norwich");
    // The screen shows the server's order, Norwich in it, with the legs around it.
    const shown = await coasts.getByRole("list", { name: "Stops of Southern Coasts" }).locator(":scope > li").evaluateAll((items) =>
      items.map((li) => li.getAttribute("aria-label")),
    );
    await expect.poll(() => placesOf(api, tripId, "Southern Coasts")).toEqual(shown);
    await expect(coasts.getByRole("listitem", { name: "Norwich" }).getByText(/^Drive from .+ to Norwich:$/).locator("..")).toContainText(/\d+ km/);
  });

  test("with a finger (touch), within an itinerary", async ({ page }) => {
    const tripId = await api.ukTrip("Drag with a finger");
    await openMix(page, api, tripId, ["Slow Heart of England", "Southern Coasts"]);
    const slow = page.getByRole("region", { name: "Slow Heart of England", exact: true });
    const cdp = await page.context().newCDPSession(page);
    const finger = new Finger(cdp);

    // Rye (stop 1) below Oxford (stop 2).
    const handle = await center(slow.getByRole("button", { name: "Drag Rye" }));
    const by = (await center(slow.getByRole("listitem", { name: "Oxford" }))).y - (await center(slow.getByRole("listitem", { name: "Rye" }))).y;
    await finger.down(handle.x, handle.y);
    await finger.move(handle.x, handle.y + 10, 4);
    await finger.move(handle.x, handle.y + by, 12);
    await finger.up();
    await expect
      .poll(() => placesOf(api, tripId, "Slow Heart of England"))
      .toEqual(["Oxford", "Rye", "Chipping Campden", "Stratford-upon-Avon", "Cambridge", "Norwich", "Canterbury"]);
  });
});

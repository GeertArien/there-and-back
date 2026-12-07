// Dragging stops on an itinerary's page with real pointer input: a mouse
// (page.mouse, in small steps, as a hand would move) and a finger (touch
// events through the Chrome DevTools Protocol, since Playwright has no
// touch-move of its own). What counts is what the server stored, read back
// through the REST API.
//
// The page scrolls by itself while a stop is held near the top or bottom
// fifth of the screen (StopList's autoScroll), and how far depends on how
// long it is held there, so on the speed of the machine. Every path below is
// therefore planned from the live layout: the rows are brought to the middle
// of the screen first, positions are read once the drag is on, the stop's
// middle ends on the middle of the slot it should take (never on a boundary
// between two), away from those edges, and the drop indicator is checked
// before letting go.
import type { CDPSession, Locator, Page } from "@playwright/test";
import { Api, expect, findStop, openItinerary, placesOf, shownPlaces, signIn, stopRow, test } from "./support";

interface Point {
  x: number;
  y: number;
}
type Box = Point & { width: number; height: number };

/** StopList's autoScroll threshold, as a part of the screen's height. */
const EDGE_Y = 0.2;

async function box(target: Locator): Promise<Box> {
  const found = await target.boundingBox();
  expect(found, "an element with a box").not.toBeNull();
  return found!;
}
const middle = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/** A pointer that remembers where it is: the mouse, or a finger. */
interface Pointer {
  at: Point;
  down(to: Point): Promise<void>;
  move(to: Point, steps: number): Promise<void>;
  up(): Promise<void>;
}

class Mouse implements Pointer {
  at: Point = { x: 0, y: 0 };
  constructor(private readonly page: Page) {}
  async down(to: Point) {
    await this.page.mouse.move(to.x, to.y);
    await this.page.mouse.down();
    this.at = to;
  }
  async move(to: Point, steps: number) {
    await this.page.mouse.move(to.x, to.y, { steps });
    this.at = to;
  }
  async up() {
    await this.page.mouse.up();
  }
}

/** A finger on the screen, through CDP: down, slow moves, up. */
class Finger implements Pointer {
  at: Point = { x: 0, y: 0 };
  constructor(private readonly cdp: CDPSession) {}
  private touch(type: "touchStart" | "touchMove" | "touchEnd", p: Point) {
    return this.cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: Math.round(p.x), y: Math.round(p.y), id: 1 }],
    });
  }
  async down(to: Point) {
    await this.touch("touchStart", to);
    this.at = to;
  }
  async move(to: Point, steps: number) {
    const from = this.at;
    for (let i = 1; i <= steps; i++) {
      await this.touch("touchMove", { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
    }
    this.at = to;
  }
  async up() {
    await this.touch("touchEnd", this.at);
  }
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

/** Waits until `target` is where it was two animation frames earlier. */
async function settled(target: Locator): Promise<void> {
  await expect
    .poll(
      () =>
        target.evaluate(
          (el) =>
            new Promise<boolean>((resolve) => {
              const before = JSON.stringify(el.getBoundingClientRect());
              requestAnimationFrame(() => requestAnimationFrame(() => resolve(JSON.stringify(el.getBoundingClientRect()) === before)));
            }),
        ),
      { message: "the layout stops moving" },
    )
    .toBe(true);
}

/** `p` is where holding a stop scrolls nothing. */
function expectAwayFromEdges(page: Page, p: Point): void {
  const { height } = page.viewportSize()!;
  expect(p.y, "clear of the top edge").toBeGreaterThan(height * EDGE_Y + 10);
  expect(p.y, "clear of the bottom edge").toBeLessThan(height * (1 - EDGE_Y) - 10);
}

/**
 * `stop` takes the slot of `onto` within the itinerary. The two rows are
 * brought to the middle of the screen; the stop is picked up by its handle
 * (down, a few pixels sideways, which starts the drag: StopList needs 4);
 * the drop point is then worked out from the boxes as they are once the
 * drag is on, and checked to be away from the edges. The order the screen
 * shows (the drop indicator included) is checked before letting go.
 */
async function drag(page: Page, pointer: Pointer, itinerary: string, stop: string, onto: string, expected: string[]) {
  const from = stopRow(page, itinerary, stop);
  const to = stopRow(page, itinerary, onto);
  // The middle between the two rows to the middle of the screen.
  const [a, b] = [middle(await box(from)), middle(await box(to))];
  await page.evaluate((y) => window.scrollBy({ top: y - window.innerHeight / 2, behavior: "instant" }), (a.y + b.y) / 2);
  await settled(to);
  const startY = await scrollY(page);

  const handle = page.getByRole("button", { name: `Drag ${stop}` });
  // Nothing on top of the handle where the pointer goes down: the lifted
  // copy of an earlier stop stays over the list while it glides into place
  // after a drop.
  await expect
    .poll(
      () =>
        handle.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }),
      { message: `nothing covers the handle of ${stop}` },
    )
    .toBe(true);
  const at = middle(await box(handle));
  expectAwayFromEdges(page, at);
  await pointer.down(at);
  await pointer.move({ x: at.x + 8, y: at.y }, 3);
  // The handle says it is held (dnd-kit sets aria-pressed); the lifted row hides its content, the handle too.
  await expect(page.getByRole("button", { name: `Drag ${stop}`, includeHidden: true })).toHaveAttribute("aria-pressed", "true");
  const grip = pointer.at.y - middle(await box(from)).y;
  const end = { x: pointer.at.x, y: middle(await box(to)).y + grip };
  expectAwayFromEdges(page, end);
  await pointer.move(end, 12);

  await expect.poll(() => shownPlaces(page, itinerary)).toEqual(expected);
  expect(await scrollY(page)).toBe(startY);
  await pointer.up();
}

test.describe("dragging stops on an itinerary's page", () => {
  const slowName = "Slow Heart of England";
  let api: Api;
  test.beforeEach(async ({ context }) => {
    api = await Api.as("Setup");
    await signIn(context, "Anna");
  });
  test.afterEach(async () => {
    await api.dispose();
  });

  test("with a mouse, down and up", async ({ page }) => {
    const tripId = await api.ukTrip("Drag with a mouse");
    await openItinerary(page, api, tripId, slowName, { edit: true });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const mouse = new Mouse(page);
    const oxford = (await api.itinerary(tripId, slowName)).stops.find((s) => s.placeName === "Oxford")!;

    // Down: Oxford (stop 2) into the slot of Chipping Campden (stop 3).
    const down = ["Rye", "Chipping Campden", "Oxford", "Stratford-upon-Avon", "Cambridge", "Norwich", "Canterbury"];
    await drag(page, mouse, slowName, "Oxford", "Chipping Campden", down);
    // The dropped order shows at once, and stays while the server answers.
    expect(await shownPlaces(page, slowName)).toEqual(down);
    await expect.poll(() => placesOf(api, tripId, slowName)).toEqual(down);
    expect(await findStop(api, tripId, oxford.id)).toMatchObject({ itinerary: slowName, position: 2 });
    await expect.poll(() => shownPlaces(page, slowName)).toEqual(down);
    await expect(page.getByRole("status").filter({ hasText: "Moved Oxford to stop 3." })).toBeVisible();

    // Up: Norwich (stop 6) into the slot of Cambridge (stop 5).
    const up = ["Rye", "Chipping Campden", "Oxford", "Stratford-upon-Avon", "Norwich", "Cambridge", "Canterbury"];
    await drag(page, mouse, slowName, "Norwich", "Cambridge", up);
    await expect.poll(() => placesOf(api, tripId, slowName)).toEqual(up);
    await expect.poll(() => shownPlaces(page, slowName)).toEqual(up);
    // The legs follow the new order, with figures from the server.
    await expect(stopRow(page, slowName, "Cambridge").getByText("Drive from Norwich to Cambridge:").locator("..")).toContainText(/\d+ km/);
  });

  test("with a finger (touch)", async ({ page }) => {
    const tripId = await api.ukTrip("Drag with a finger");
    await openItinerary(page, api, tripId, slowName, { edit: true });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const finger = new Finger(await page.context().newCDPSession(page));

    // Rye (stop 1) into the slot of Oxford (stop 2).
    const within = ["Oxford", "Rye", "Chipping Campden", "Stratford-upon-Avon", "Cambridge", "Norwich", "Canterbury"];
    await drag(page, finger, slowName, "Rye", "Oxford", within);
    await expect.poll(() => placesOf(api, tripId, slowName)).toEqual(within);
    await expect.poll(() => shownPlaces(page, slowName)).toEqual(within);
  });

  test("only the handle starts a drag: swiping over a row scrolls the page", async ({ page }) => {
    const tripId = await api.ukTrip("Swipe over a row");
    await openItinerary(page, api, tripId, slowName, { edit: true });
    const finger = new Finger(await page.context().newCDPSession(page));
    const before = await placesOf(api, tripId, slowName);
    const startY = await scrollY(page);
    const name = page.getByRole("link", { name: "Cambridge", exact: true });
    await name.scrollIntoViewIfNeeded();
    const y0 = await scrollY(page);
    const at = middle(await box(name));
    await finger.down({ x: at.x + 30, y: at.y });
    await finger.move({ x: at.x + 30, y: at.y - 200 }, 10);
    await finger.up();
    await expect.poll(() => scrollY(page)).toBeGreaterThan(y0);
    expect(startY).toBeLessThanOrEqual(y0);
    expect(await placesOf(api, tripId, slowName)).toEqual(before);
  });
});

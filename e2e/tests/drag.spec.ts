// Dragging stops on Mix with real pointer input: a mouse (page.mouse, in
// small steps, as a hand would move) and a finger (touch events through the
// Chrome DevTools Protocol, since Playwright has no touch-move of its own).
// What counts is what the server stored, read back through the REST API.
//
// Mix scrolls the page (and the strip of itineraries) by itself while a
// stop is held near an edge: the top and bottom 12% of the screen, the left
// and right 18% (MixBoard's autoScroll). How far it scrolls depends on how
// long the stop is held there, so on the speed of the machine. Every path
// below is therefore planned from the live layout: the rows are brought to
// the middle of the screen first, the pointer only enters an edge on purpose
// (to scroll the strip to the other itinerary, then waits until it has),
// the stop's middle ends on the middle of the slot it should take (never on
// a boundary between two), and the drop indicator is checked before letting
// go.
import type { CDPSession, Locator, Page } from "@playwright/test";
import { Api, expect, findStop, placesOf, signIn, test } from "./support";

interface Point {
  x: number;
  y: number;
}
type Box = Point & { width: number; height: number };

/** MixBoard's autoScroll thresholds, as parts of the screen. */
const EDGE_Y = 0.12;
const EDGE_X = 0.18;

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

const stopsOf = (column: Locator) => column.getByRole("list", { name: /^Stops of / }).locator(":scope > li");
const rowOf = (column: Locator, name: string) => stopsOf(column).and(column.getByRole("listitem", { name, exact: true }));

/**
 * The stops of a column top to bottom as the screen shows them, transforms
 * included: while a stop is held, this is where it would land (its slot is
 * the dashed outline it left behind).
 */
function shownOrder(column: Locator): Promise<string[]> {
  return stopsOf(column).evaluateAll((items) =>
    items
      .map((li) => ({ name: li.getAttribute("aria-label") ?? "", top: li.getBoundingClientRect().top }))
      .sort((a, b) => a.top - b.top)
      .map((s) => s.name),
  );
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

/**
 * Mix with only these two itineraries shown (the rest hidden through the
 * URL, as the "Shown" toggles do), once it has stopped moving: every leg
 * routed (no "…" placeholders), fonts in, and the strip where it was a
 * moment ago.
 */
async function openMix(page: Page, api: Api, tripId: string, show: [string, string]): Promise<void> {
  const hide = (await api.itineraries(tripId)).filter((it) => !show.includes(it.name)).map((it) => it.id);
  await page.goto(`/trips/${tripId}/route/mix?hide=${hide.join(",")}`);
  for (const name of show) {
    const column = page.getByRole("region", { name, exact: true });
    await expect(stopsOf(column).first()).toBeVisible();
    await expect(column.getByText("…", { exact: true })).toHaveCount(0);
  }
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settled(page.getByRole("region", { name: "Itineraries" }));
}

/** Scrolls the page so `row` is in the middle of the screen, far from the edges where a held stop scrolls it. */
async function toMiddle(row: Locator): Promise<void> {
  await row.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await settled(row);
}

/** `p` is where holding a stop scrolls nothing. */
function expectAwayFromEdges(page: Page, p: Point): void {
  const { width, height } = page.viewportSize()!;
  expect(p.y, "clear of the top edge").toBeGreaterThan(height * EDGE_Y + 10);
  expect(p.y, "clear of the bottom edge").toBeLessThan(height * (1 - EDGE_Y) - 10);
  expect(p.x, "clear of the left edge").toBeGreaterThan(width * EDGE_X + 10);
  expect(p.x, "clear of the right edge").toBeLessThan(width * (1 - EDGE_X) - 10);
}

/**
 * Picks `stop` up by its handle: down, a few pixels sideways, which starts
 * the drag (MixBoard needs 4), then level to the middle of the column, out
 * of the strip's left edge, without leaving the stop's slot. Returns how
 * far the pointer is from the middle of the stop's row; a drop point is a
 * slot's middle plus this.
 */
async function pickUp(column: Locator, pointer: Pointer, stop: string): Promise<Point> {
  const handle = column.getByRole("button", { name: `Drag ${stop}` });
  // Nothing on top of the handle where the pointer goes down: the lifted
  // copy of an earlier stop stays over the list while it glides into place
  // after a drop, and a press on it would select text instead of dragging.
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
  await pointer.down(at);
  await pointer.move({ x: at.x + 8, y: at.y }, 3);
  // The handle says it is held (dnd-kit sets aria-pressed); the lifted row hides its content, the handle too.
  await expect(column.getByRole("button", { name: `Drag ${stop}`, includeHidden: true })).toHaveAttribute("aria-pressed", "true");
  await pointer.move({ x: middle(await box(column)).x, y: at.y }, 6);
  const row = middle(await box(rowOf(column, stop)));
  return { x: pointer.at.x - row.x, y: pointer.at.y - row.y };
}

/**
 * Within one itinerary: `stop` takes the slot of `onto` (it moves to that
 * index). The drop point is worked out from the boxes as they are once the
 * drag is on, and checked to be away from the edges.
 */
async function dragWithin(page: Page, pointer: Pointer, column: Locator, stop: string, onto: string, expected: string[]) {
  await toMiddle(rowOf(column, onto));
  const startY = await scrollY(page);
  const grip = await pickUp(column, pointer, stop);
  const slot = middle(await box(rowOf(column, onto)));
  const end = { x: pointer.at.x, y: slot.y + grip.y };
  expectAwayFromEdges(page, end);
  await pointer.move(end, 12);
  // The drop indicator is in the slot it should land in, and nothing scrolled.
  await expect.poll(() => shownOrder(column)).toEqual(expected);
  expect(await scrollY(page)).toBe(startY);
  await pointer.up();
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
    const strip = page.getByRole("region", { name: "Itineraries" });
    const mouse = new Mouse(page);
    const oxford = (await api.itinerary(tripId, "Slow Heart of England")).stops.find((s) => s.placeName === "Oxford")!;

    // Within: Oxford (stop 2) into the slot of Chipping Campden (stop 3).
    const within = ["Rye", "Chipping Campden", "Oxford", "Stratford-upon-Avon", "Cambridge", "Norwich", "Canterbury"];
    await dragWithin(page, mouse, slow, "Oxford", "Chipping Campden", within);
    await expect.poll(() => placesOf(api, tripId, "Slow Heart of England")).toEqual(within);
    expect(await findStop(api, tripId, oxford.id)).toMatchObject({ itinerary: "Slow Heart of England", position: 2 });
    await expect.poll(() => shownOrder(slow)).toEqual(within);
    await settled(strip);

    // Between: Norwich (stop 6 of "Slow Heart of England") into "Southern
    // Coasts", just before Lyme Regis (also stop 6, so the path stays level
    // and away from the top and bottom). Columns follow the itineraries'
    // order, so "Southern Coasts" is left of "Slow Heart of England", out of
    // sight once Norwich is brought into view: the stop is held at the left
    // edge until the strip has scrolled back to its start, then moved onto
    // the middle of its new slot.
    const norwich = (await api.itinerary(tripId, "Slow Heart of England")).stops.find((s) => s.placeName === "Norwich")!;
    const coastsBefore = await placesOf(api, tripId, "Southern Coasts");
    const at = coastsBefore.indexOf("Lyme Regis");
    const between = [...coastsBefore.slice(0, at), "Norwich", ...coastsBefore.slice(at)];
    await toMiddle(rowOf(slow, "Norwich"));
    const startY = await scrollY(page);
    expect((await box(coasts)).x + (await box(coasts)).width).toBeLessThan((await box(slow)).x);

    const grip = await pickUp(slow, mouse, "Norwich");
    // Level with Lyme Regis's row first, still inside its own column.
    const level = { x: mouse.at.x, y: middle(await box(rowOf(coasts, "Lyme Regis"))).y + grip.y };
    expectAwayFromEdges(page, level);
    await mouse.move(level, 8);
    // Into the left edge, until the strip is back at its start.
    await mouse.move({ x: 8, y: level.y }, 12);
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft), { message: "the strip scrolls to its start" }).toBe(0);
    // It went in just before the stop it came in over: Norwich's slot is there now.
    await expect(rowOf(coasts, "Norwich")).toBeAttached();
    await settled(coasts);
    const slot = middle(await box(rowOf(coasts, "Norwich")));
    const over = { x: middle(await box(coasts)).x, y: slot.y + grip.y };
    expectAwayFromEdges(page, over);
    await mouse.move(over, 8);

    await expect.poll(() => shownOrder(coasts)).toEqual(between);
    expect(await scrollY(page)).toBe(startY);
    await mouse.up();

    await expect.poll(() => placesOf(api, tripId, "Southern Coasts")).toEqual(between);
    expect(await findStop(api, tripId, norwich.id)).toMatchObject({ itinerary: "Southern Coasts", position: at });
    expect(await placesOf(api, tripId, "Slow Heart of England")).not.toContain("Norwich");
    // The screen shows the server's order, with the legs around Norwich routed.
    await expect.poll(() => shownOrder(coasts)).toEqual(between);
    await expect(rowOf(coasts, "Norwich").getByText(/^Drive from .+ to Norwich:$/).locator("..")).toContainText(/\d+ km/);
  });

  test("with a finger (touch), within an itinerary", async ({ page }) => {
    const tripId = await api.ukTrip("Drag with a finger");
    await openMix(page, api, tripId, ["Slow Heart of England", "Southern Coasts"]);
    const slow = page.getByRole("region", { name: "Slow Heart of England", exact: true });
    const finger = new Finger(await page.context().newCDPSession(page));

    // Rye (stop 1) into the slot of Oxford (stop 2).
    const within = ["Oxford", "Rye", "Chipping Campden", "Stratford-upon-Avon", "Cambridge", "Norwich", "Canterbury"];
    await dragWithin(page, finger, slow, "Rye", "Oxford", within);
    await expect.poll(() => placesOf(api, tripId, "Slow Heart of England")).toEqual(within);
    await expect.poll(() => shownOrder(slow)).toEqual(within);
  });
});

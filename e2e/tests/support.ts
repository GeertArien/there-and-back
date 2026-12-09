// Shared pieces of the browser tests: a REST client for setting up and
// checking data, a person (a browser context with a name and the token
// already saved), and the network guard that keeps map tiles offline.
import {
  expect,
  request,
  test as base,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { BASE_URL, TOKEN } from "../env";

/** The settings keys of the web app (apps/web/src/lib/stores/settings.ts). */
const NAME_KEY = "there-and-back.name";
const TOKEN_KEY = "there-and-back.token";

/** A 1×1 transparent PNG, the answer to every map tile request. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

/** Requests to anywhere else in this worker's current test; the test fails if there are any. */
const outside: string[] = [];

/**
 * Map tiles come from tile.openstreetmap.org; the tests answer them locally,
 * so they never touch the network and maps still lay out. Any other request
 * that would leave the test server is refused and fails the test, so a new
 * outside call cannot slip in unnoticed.
 */
export async function guardNetwork(context: BrowserContext): Promise<void> {
  // Playwright tries routes newest first: the tiles' route comes last so it wins.
  await context.route(
    (url) => url.origin !== BASE_URL && url.protocol !== "data:" && url.protocol !== "blob:",
    (route) => {
      outside.push(route.request().url());
      return route.abort("blockedbyclient");
    },
  );
  await context.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: PNG }),
  );
}

/**
 * `E2E_CPU_THROTTLE=4` runs every page on a CPU four times slower (Chrome's
 * own throttling), to shake out tests that only pass on a fast machine.
 */
const CPU_THROTTLE = Number(process.env.E2E_CPU_THROTTLE ?? 1);

async function throttle(page: Page): Promise<void> {
  if (CPU_THROTTLE <= 1) return;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE });
}

/** Saves a name (and the token) in the page's storage before the app starts: no first-run sheet. */
export async function signIn(context: BrowserContext, name: string): Promise<void> {
  await context.addInitScript(
    ([nameKey, tokenKey, n, t]) => {
      if (!window.localStorage.getItem(nameKey)) {
        window.localStorage.setItem(nameKey, n);
        window.localStorage.setItem(tokenKey, t);
      }
    },
    [NAME_KEY, TOKEN_KEY, name, TOKEN] as const,
  );
}

/** A second (or first) person: their own browser context at phone size, signed in under their name. */
export async function newPerson(browser: Browser, name: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  await guardNetwork(context);
  await signIn(context, name);
  const page = await context.newPage();
  await throttle(page);
  return { context, page };
}

// --- The REST API ---------------------------------------------------------------

export interface Stop {
  id: string;
  itineraryId: string;
  placeId: string;
  placeName: string;
  description: string;
  starred: boolean;
  commentsCount: number;
  nights: number;
  position: number;
  ideas: Array<{ id: string; title: string; link: string | null; bookAhead: boolean }>;
}
/** A picture of a place, the parts the tests read. */
export interface PictureRef {
  url: string;
  thumbUrl: string;
  credit: string;
  sourcePageUrl: string;
}
/** A place of the trip as get_place answers it, the parts the tests read. */
export interface Place {
  id: string;
  name: string;
  description: string;
  starred: boolean;
  /** 0 to 3 (decision 56). */
  stars: number;
  region: string;
  country: string;
  image: PictureRef | null;
  imagesPending: boolean;
  /** get_place only: the pictures shown (cover first) and the hidden ones. */
  images?: PictureRef[];
  hiddenImages?: PictureRef[];
  coverImageUrl?: string | null;
  usedIn: Array<{ itineraryId: string; itineraryName: string; stopId: string; nights: number }>;
  comments: Array<{ author: { kind: string; label: string }; text: string }>;
}
/** A chosen connection (decision 59), the parts the tests read. */
export interface Connection {
  id: string;
  mode: string;
  name: string;
  fromName: string;
  toName: string;
  durationMinutes: number | null;
  nightsOnBoard: number;
  link: string | null;
  departureDate: string | null;
  arrivalDate: string | null;
  legIndex: number;
}
export interface Itinerary {
  id: string;
  name: string;
  chosen: boolean;
  stops: Stop[];
  connections: Connection[];
  /** Stops and connections in route order. */
  items: Array<{ type: "stop" | "connection"; id: string; position: number }>;
  summary: {
    totalNights: number;
    nightsOnBoard: number;
    legs: Array<{ type: "road" | "connection"; fromName: string; toName: string; durationMinutes: number | null }>;
  };
  violations: Array<{ code: string; severity: "error" | "warning" }>;
}

/** One end of a connection as add_connection takes it: a name with its coordinates. */
export interface ConnectionEnd {
  placeName: string;
  lat: number;
  lon: number;
}

/** The REST API as `actor` (the X-Actor header: who the change log names). */
export class Api {
  private constructor(private readonly ctx: APIRequestContext) {}

  static async as(actor: string): Promise<Api> {
    const ctx = await request.newContext({
      baseURL: `${BASE_URL}/api/`,
      extraHTTPHeaders: { Authorization: `Bearer ${TOKEN}`, "X-Actor": actor },
    });
    return new Api(ctx);
  }

  async dispose(): Promise<void> {
    await this.ctx.dispose();
  }

  private async call<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, data?: unknown): Promise<T> {
    const response = await this.ctx.fetch(path, { method, ...(data !== undefined ? { data } : {}) });
    const text = await response.text();
    expect(response.ok(), `${method} ${path}: ${response.status()} ${text}`).toBe(true);
    return (text ? JSON.parse(text) : null) as T;
  }

  /** Adds a tool server in Settings → Tool servers; returns its id. */
  async addToolServer(server: { name: string; url: string; apiKey?: string }): Promise<string> {
    return (await this.call<{ id: string }>("POST", "tool-servers", server)).id;
  }

  async removeToolServer(id: string): Promise<void> {
    await this.call("DELETE", `tool-servers/${id}`);
  }

  async createTrip(title: string): Promise<string> {
    const result = await this.call<{ trip: { id: string } }>("POST", "trips", { title });
    return result.trip.id;
  }

  /** The brief the scripted interview saves: from Antwerp, 21 nights, 4.5 h per leg. */
  async setUkBrief(tripId: string): Promise<void> {
    await this.call("PATCH", `trips/${tripId}`, {
      origin: { name: "Antwerp", country: "BE" },
      transportMode: "car",
      totalNights: 21,
      maxDriveHoursPerLeg: 4.5,
      paceRules: "Two or three nights per stop.",
    });
  }

  /**
   * A trip with the UK brief and the scripted assistant's four itineraries,
   * made through the chat route as the assistant would (the fixture routes
   * cover exactly those).
   */
  async ukTrip(title: string): Promise<string> {
    const tripId = await this.createTrip(title);
    await this.setUkBrief(tripId);
    const response = await this.ctx.post(`trips/${tripId}/chat`, { data: { flow: "generate_options" } });
    const stream = await response.text();
    expect(response.ok(), stream).toBe(true);
    expect(stream).toContain("event: done");
    expect((await this.itineraries(tripId)).length).toBe(4);
    // The run was stored as a conversation (decision 58), which the chat
    // would open as the trip's latest. It is only setup: delete it, so the
    // tests start from a trip whose chat is empty, as before.
    const conversationId = /"conversationId":"([^"]+)"/.exec(stream)?.[1];
    expect(conversationId, stream).toBeTruthy();
    await this.call("DELETE", `conversations/${conversationId}`);
    return tripId;
  }

  /**
   * The owner's "Scotland & the North" (decision 59): from Antwerp on
   * 26 June 2027, 12 nights, at most 4 h of driving a day, with "By car":
   * Newcastle (2), Edinburgh (3), Pitlochry (2), Alnwick (1) and York (2),
   * all on the recorded fixture routes.
   */
  async scotlandTrip(title: string): Promise<string> {
    const { trip } = await this.call<{ trip: { id: string } }>("POST", "trips", {
      title,
      origin: { name: "Antwerp", country: "BE" },
      startDate: "2027-06-26",
      totalNights: 12,
      maxDriveHoursPerLeg: 4,
    });
    await this.call("POST", `trips/${trip.id}/itineraries`, {
      name: "By car",
      theme: "Through the tunnel",
      stops: [
        { placeName: "Newcastle upon Tyne", nights: 2 },
        { placeName: "Edinburgh", nights: 3 },
        { placeName: "Pitlochry", nights: 2 },
        { placeName: "Alnwick", nights: 1 },
        { placeName: "York", nights: 2 },
      ],
    });
    return trip.id;
  }

  /** add_connection, at the end unless `placement` says otherwise; returns its id. */
  async addConnection(
    itineraryId: string,
    input: { from: ConnectionEnd; to: ConnectionEnd; mode: string; name: string; durationMinutes?: number | null; nightsOnBoard?: number; position?: number },
  ): Promise<string> {
    const { itinerary } = await this.call<{ itinerary: Itinerary }>("POST", `itineraries/${itineraryId}/connections`, input);
    return itinerary.connections.find((c) => c.name === input.name)!.id;
  }

  async itineraries(tripId: string): Promise<Itinerary[]> {
    return (await this.call<{ itineraries: Itinerary[] }>("GET", `trips/${tripId}/itineraries?detail=full`)).itineraries;
  }

  async itinerary(tripId: string, name: string): Promise<Itinerary> {
    const found = (await this.itineraries(tripId)).find((it) => it.name === name);
    expect(found, `itinerary "${name}"`).toBeTruthy();
    return found!;
  }

  async copy(itineraryId: string, name: string): Promise<string> {
    const result = await this.call<{ itinerary: { id: string } }>("POST", `itineraries/${itineraryId}/copy`, { name });
    return result.itinerary.id;
  }

  /**
   * The scripted assistant's Mix options, as the chat would run it: "Coast
   * and Wales", 11 stops copied from "Southern Coasts" and "Wales and the
   * Marches". Returns its id.
   */
  async mix(tripId: string): Promise<string> {
    const response = await this.ctx.post(`trips/${tripId}/chat`, {
      data: { flow: "mix_options", request: "Take the coast from Southern Coasts and Wales from Wales and the Marches" },
    });
    const stream = await response.text();
    expect(response.ok(), stream).toBe(true);
    expect(stream).toContain("event: done");
    return (await this.itinerary(tripId, "Coast and Wales")).id;
  }

  /** The trip's change log, newest first. */
  async changes(tripId: string): Promise<Array<{ action: string; summary: string; undone: boolean }>> {
    return (await this.call<{ changes: Array<{ action: string; summary: string; undone: boolean }> }>("GET", `trips/${tripId}/changes?limit=100`)).changes;
  }

  async place(placeId: string): Promise<Place> {
    return this.call<Place>("GET", `places/${placeId}`);
  }

  /** The trip's places as list_places sorts them: most stars first, then by name. */
  async places(tripId: string): Promise<Place[]> {
    return (await this.call<{ places: Place[] }>("GET", `trips/${tripId}/places`)).places;
  }

  /**
   * Waits for the background fill (decision 56): every place with its
   * region looked up and its pictures no longer pending, so the pages show
   * what the tests look for.
   */
  async placesSettled(tripId: string): Promise<Place[]> {
    await expect
      .poll(async () => (await this.places(tripId)).every((p) => p.region !== "" && !p.imagesPending), { timeout: 20_000 })
      .toBe(true);
    return this.places(tripId);
  }

  async setStars(placeId: string, stars: number): Promise<void> {
    await this.call("PATCH", `places/${placeId}`, { stars });
  }

  async removeStop(stopId: string): Promise<void> {
    await this.call("DELETE", `stops/${stopId}`);
  }

  async setNights(stopId: string, nights: number): Promise<void> {
    await this.call("PATCH", `stops/${stopId}`, { nights });
  }

  async choose(itineraryId: string): Promise<void> {
    await this.call("POST", `itineraries/${itineraryId}/choose`, {});
  }
}

/** Where a stop is now, across the trip. */
export async function findStop(api: Api, tripId: string, stopId: string): Promise<{ itinerary: string; position: number; stop: Stop } | null> {
  for (const it of await api.itineraries(tripId)) {
    const index = it.stops.findIndex((s) => s.id === stopId);
    if (index >= 0) return { itinerary: it.name, position: index, stop: it.stops[index]! };
  }
  return null;
}

/** The ordered place names of one itinerary. */
export async function placesOf(api: Api, tripId: string, name: string): Promise<string[]> {
  return (await api.itinerary(tripId, name)).stops.map((s) => s.placeName);
}

// --- An itinerary's page ------------------------------------------------------------

/** The stops list of the itinerary page. */
export const stopList = (page: Page, name: string) => page.getByRole("list", { name: `Stops of ${name}`, exact: true });

/** One stop's row (its `li`) on the itinerary page. */
export const stopRow = (page: Page, itinerary: string, stop: string) =>
  stopList(page, itinerary).locator(":scope > li").and(page.getByRole("listitem", { name: stop, exact: true }));

/** The place names as the itinerary page lists them, top to bottom. */
export function shownPlaces(page: Page, itinerary: string): Promise<string[]> {
  return stopList(page, itinerary)
    .locator(":scope > li")
    .evaluateAll((items) =>
      items
        .map((li) => ({ name: li.getAttribute("aria-label") ?? "", top: li.getBoundingClientRect().top }))
        .sort((a, b) => a.top - b.top)
        .map((s) => s.name),
    );
}

/**
 * Opens an itinerary's page straight from its URL, with its stops listed and
 * every leg routed (no "…" placeholders); `edit` turns on editing.
 */
export async function openItinerary(page: Page, api: Api, tripId: string, name: string, options: { edit?: boolean } = {}): Promise<void> {
  const it = await api.itinerary(tripId, name);
  await page.goto(`/trips/${tripId}/route/itineraries/${it.id}`);
  await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  await expect(stopList(page, name).locator(":scope > li").first()).toBeVisible();
  if (options.edit) {
    await page.getByRole("button", { name: "Edit stops" }).click();
    await expect(page.getByRole("button", { name: "Done" })).toBeVisible();
  }
  await expect(stopList(page, name).getByText("…", { exact: true })).toHaveCount(0);
}

/** Opens a stop's menu on the itinerary page (editing) and picks an item. */
export async function stopMenu(page: Page, stop: string, item: string): Promise<void> {
  await page.getByRole("button", { name: `Actions for ${stop}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

// --- The assistant's panel --------------------------------------------------------

/** The assistant's panel, opened from the trip header. */
export async function openAssistant(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Assistant", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Assistant" });
  await expect(panel).toBeVisible();
  return panel;
}

export async function closeAssistant(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Close the assistant" }).click();
  await expect(page.getByRole("dialog", { name: "Assistant" })).toBeHidden();
}

/** Types a message and sends it (on a phone Enter is a new line, so with Send). */
export async function send(panel: Locator, text: string): Promise<void> {
  await panel.getByRole("textbox", { name: "Message" }).fill(text);
  await panel.getByRole("button", { name: "Send" }).click();
}

/** Waits until the assistant's reply containing `text` is there and its run is over. */
export async function reply(panel: Locator, text: string | RegExp): Promise<void> {
  await expect(panel.getByRole("log", { name: "Conversation" })).toContainText(text, { timeout: 15_000 });
  await expect(panel.getByRole("log", { name: "Conversation" })).toHaveAttribute("aria-busy", "false");
}

/** Playwright's test, with the network guard on every page's context. */
export const test = base.extend<{ noOutsideRequests: void }>({
  context: async ({ context }, use) => {
    await guardNetwork(context);
    await use(context);
  },
  page: async ({ page }, use) => {
    await throttle(page);
    await use(page);
  },
  // Every test, also those with their own contexts (newPerson): nothing left the test server.
  noOutsideRequests: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixtures a function asks for from its pattern.
    async ({}, use) => {
      outside.length = 0;
      await use();
      expect(outside, "requests that would have left the test server").toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

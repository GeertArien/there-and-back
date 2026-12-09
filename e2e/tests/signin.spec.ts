// Sign-in mode (decisions 51 and 52), on the second test server: people
// sign in with the fake identity provider, the first one gets the trip from
// before users, and the other sees it only once it is shared with them; then
// sharing, losing access, leaving, personal tokens and the AI settings of
// someone who is not an admin, through the screens. The server's database is
// fresh per run and the first test needs Ann to be the first ever to sign in
// (she gets the old trip and is the admin), so the tests run in order, in one
// worker, once per run (not with --repeat-each). Every later test makes its
// own trip.
import { expect, test as base, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { OIDC_URL, OLD_TRIP_TITLE, SIGNIN_URL } from "../env";

/** The header the server asks for on changes made with the session cookie (CSRF). */
const CSRF = { "X-Requested-By": "there-and-back" };

/** Requests to anywhere but the sign-in server and the fake provider; the test fails if there are any. */
const outside: string[] = [];

async function person(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: SIGNIN_URL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.route(
    (url) => url.origin !== SIGNIN_URL && url.origin !== OIDC_URL && url.protocol !== "data:" && url.protocol !== "blob:",
    (route) => {
      outside.push(route.request().url());
      return route.abort("blockedbyclient");
    },
  );
  return { context, page: await context.newPage() };
}

/** Opens the trips list, signs in at the fake provider as `name`, and lands back on it. */
async function signIn(page: Page, name: string): Promise<void> {
  await page.goto("/trips");
  await expect(page.getByText("Sign in to see your trips.")).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: `Sign in as ${name}` }).click();
  await expect(page).toHaveURL(`${SIGNIN_URL}/trips`);
  await expect(page.getByRole("heading", { level: 1, name: "There & Back" })).toBeVisible();
}

/** Opens the trips list signed in, and waits until my own live stream is open (it tells me about trips shared with me). */
async function signInListening(page: Page, name: string): Promise<void> {
  const listening = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/events" && r.status() === 200);
  await signIn(page, name);
  await listening;
}

/** A new trip of `page`'s user, made through the API; its id. */
async function newTrip(page: Page, title: string): Promise<string> {
  const made = await page.request.post("/api/trips", { data: { title }, headers: CSRF });
  expect(made.status(), await made.text()).toBe(200);
  return ((await made.json()) as { trip: { id: string } }).trip.id;
}

/** Shares a trip through the API, for tests about what comes after. */
async function shareWithBob(page: Page, tripId: string): Promise<void> {
  const shared = await page.request.post(`/api/trips/${tripId}/members`, { data: { username: "bob" }, headers: CSRF });
  expect(shared.status(), await shared.text()).toBe(200);
}

/** The trip's brief, with its stream open. */
async function openTrip(page: Page, tripId: string): Promise<void> {
  const streaming = page.waitForResponse((r) => r.url().includes(`/api/events?tripId=${tripId}`) && r.status() === 200);
  await page.goto(`/trips/${tripId}/route/brief`);
  await streaming;
}

const test = base.extend<{ noOutsideRequests: void }>({
  noOutsideRequests: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixtures a function asks for from its pattern.
    async ({}, use) => {
      outside.length = 0;
      await use();
      expect(outside, "requests that would have left the test servers").toEqual([]);
    },
    { auto: true },
  ],
});

test.describe.configure({ mode: "serial" });

test("two people sign in; the trip from before is the first one's until it is shared", async ({ browser }) => {
  const ann = await person(browser);
  const bob = await person(browser);

  // Ann is first: the trip from before sign-in is hers.
  await signIn(ann.page, "Ann");
  await expect(ann.page.getByRole("list", { name: "Trips" }).getByText(OLD_TRIP_TITLE)).toBeVisible();

  // Bob sees nothing of it, also not by its address.
  await signIn(bob.page, "Bob");
  await expect(bob.page.getByText("No trips yet.", { exact: false })).toBeVisible();
  const hidden = await bob.page.request.get("/api/trips/old-trip");
  expect(hidden.status()).toBe(404);

  // Ann shares it through the API (share_trip), with her session cookie.
  const shared = await ann.page.request.post("/api/trips/old-trip/members", { data: { username: "bob" }, headers: CSRF });
  expect(shared.status(), await shared.text()).toBe(200);
  // Without the CSRF header a change made with the cookie is refused.
  const forged = await ann.page.request.post("/api/trips/old-trip/members", { data: { username: "bob" } });
  expect(forged.status()).toBe(403);

  // Bob now sees it, and edits its brief.
  await bob.page.reload();
  await bob.page.getByRole("link", { name: new RegExp(OLD_TRIP_TITLE) }).click();
  await bob.page.getByRole("button", { name: "Edit the brief" }).click();
  await bob.page.getByLabel("Brief", { exact: true }).fill("Bob was here.");
  await bob.page.getByRole("button", { name: "Save" }).click();
  // Saved: the form closes and the brief reads as text again.
  await expect(bob.page.getByRole("button", { name: "Edit the brief" })).toBeVisible();
  await expect(bob.page.getByText("Bob was here.")).toBeVisible();

  // Ann reads Bob's change.
  type Trip = { brief: string; role: string; members: Array<{ username: string; role: string }> };
  const read = async () => (await (await ann.page.request.get("/api/trips/old-trip")).json()) as Trip;
  await expect.poll(async () => (await read()).brief).toBe("Bob was here.");
  const trip = await read();
  expect(trip.role).toBe("owner");
  expect(trip.members.map((m) => `${m.username}:${m.role}`).sort()).toEqual(["ann:owner", "bob:member"]);

  // Bob signs out from Settings and is back at the sign-in page.
  await bob.page.goto("/settings");
  await expect(bob.page.getByText("Signed in as")).toContainText("Bob");
  await bob.page.getByRole("button", { name: "Sign out" }).click();
  await expect(bob.page.getByText("Sign in to see your trips.")).toBeVisible();
  expect((await bob.page.request.get("/api/trips")).status()).toBe(401);

  await ann.context.close();
  await bob.context.close();
});

test("the owner shares from the trip's page; it appears on the other's list without a reload; the member edits but cannot change the sharing", async ({ browser }) => {
  const ann = await person(browser);
  const bob = await person(browser);
  await signIn(ann.page, "Ann");
  await signInListening(bob.page, "Bob");
  const title = "Shared from the page";
  const tripId = await newTrip(ann.page, title);

  // Ann: Brief → Sharing, where only she is listed, then Bob is picked.
  await ann.page.goto(`/trips/${tripId}/route/brief`);
  await ann.page.getByRole("link", { name: "Sharing: Share this trip" }).click();
  await expect(ann.page).toHaveURL(new RegExp(`/trips/${tripId}/route/sharing$`));
  await expect(ann.page.getByRole("list", { name: "Shared with" }).getByRole("listitem")).toHaveCount(1);
  await ann.page.getByRole("button", { name: "Share with Bob" }).click();
  await expect(ann.page.getByRole("list", { name: "Shared with" }).getByRole("listitem")).toHaveCount(2);
  await expect(ann.page.getByRole("list", { name: "Shared with" })).toContainText("Bob");

  // Bob's list, open all along, shows it with a quiet notice.
  const bobsTrips = bob.page.getByRole("list", { name: "Trips" });
  await expect(bobsTrips.getByRole("link", { name: new RegExp(title) })).toContainText("Shared by Ann");
  await expect(bob.page.getByRole("status").filter({ hasText: `Ann shared "${title}" with you.` })).toBeVisible();

  // Ann's list says whom it is shared with.
  await ann.page.goto("/trips");
  await expect(ann.page.getByRole("list", { name: "Trips" }).getByRole("link", { name: new RegExp(title) })).toContainText("Shared with Bob");

  // Bob edits the brief; it is saved for both.
  await bobsTrips.getByRole("link", { name: new RegExp(title) }).click();
  await bob.page.getByRole("button", { name: "Edit the brief" }).click();
  await bob.page.getByLabel("Brief", { exact: true }).fill("Bob's idea: the coast.");
  await bob.page.getByRole("button", { name: "Save" }).click();
  await expect(bob.page.getByText("Bob's idea: the coast.")).toBeVisible();
  await expect
    .poll(async () => ((await (await ann.page.request.get(`/api/trips/${tripId}`)).json()) as { brief: string }).brief)
    .toBe("Bob's idea: the coast.");

  // Bob reads the sharing but cannot change it: no controls, and the server refuses.
  await bob.page.getByRole("link", { name: "Sharing: Shared by Ann" }).click();
  await expect(bob.page.getByText("Ann owns this trip.")).toBeVisible();
  await expect(bob.page.getByRole("list", { name: "Shared with" }).getByRole("listitem")).toHaveCount(2);
  await expect(bob.page.getByRole("button", { name: /^Stop sharing with/ })).toHaveCount(0);
  await expect(bob.page.getByRole("button", { name: /^Share with/ })).toHaveCount(0);
  await expect(bob.page.getByRole("button", { name: "Leave this trip" })).toBeVisible();
  const members = (await (await bob.page.request.get(`/api/trips/${tripId}`)).json()) as { members: Array<{ userId: string; role: string }> };
  const annId = members.members.find((m) => m.role === "owner")!.userId;
  const refused = await bob.page.request.delete(`/api/trips/${tripId}/members/${annId}`, { headers: CSRF });
  expect(refused.status()).toBe(403);

  await ann.context.close();
  await bob.context.close();
});

test("the owner stops sharing while the member has the trip open: the member lands on the trips list with a sentence", async ({ browser }) => {
  const ann = await person(browser);
  const bob = await person(browser);
  await signIn(ann.page, "Ann");
  await signInListening(bob.page, "Bob");
  const title = "Taken away while open";
  const tripId = await newTrip(ann.page, title);
  await shareWithBob(ann.page, tripId);

  await openTrip(bob.page, tripId);
  await expect(bob.page.getByRole("heading", { level: 1, name: title })).toBeVisible();

  await ann.page.goto(`/trips/${tripId}/route/sharing`);
  await ann.page.getByRole("button", { name: "Stop sharing with Bob" }).click();
  const ask = ann.page.getByRole("alertdialog");
  await expect(ask).toContainText("This cannot be undone");
  await ask.getByRole("button", { name: "Stop sharing" }).click();
  await expect(ann.page.getByRole("list", { name: "Shared with" }).getByRole("listitem")).toHaveCount(1);

  // Bob is moved to his trips, told calmly, with no error.
  await expect(bob.page).toHaveURL(`${SIGNIN_URL}/trips`);
  await expect(bob.page.getByText(`Ann stopped sharing "${title}" with you.`)).toBeVisible();
  await expect(bob.page.getByRole("list", { name: "Trips" }).getByText(title)).toHaveCount(0);
  await expect(bob.page.getByRole("alert")).toHaveCount(0);

  await ann.context.close();
  await bob.context.close();
});

test("a member leaves a trip; the owner sees it go live", async ({ browser }) => {
  const ann = await person(browser);
  const bob = await person(browser);
  await signIn(ann.page, "Ann");
  await signIn(bob.page, "Bob");
  const title = "Left by Bob";
  const tripId = await newTrip(ann.page, title);
  await shareWithBob(ann.page, tripId);

  await openTrip(ann.page, tripId);
  await ann.page.getByRole("link", { name: "Sharing: Shared with Bob" }).click();
  await expect(ann.page.getByRole("list", { name: "Shared with" }).getByRole("listitem")).toHaveCount(2);

  await bob.page.goto(`/trips/${tripId}/route/sharing`);
  await bob.page.getByRole("button", { name: "Leave this trip" }).click();
  await bob.page.getByRole("alertdialog").getByRole("button", { name: "Leave" }).click();
  await expect(bob.page).toHaveURL(`${SIGNIN_URL}/trips`);
  await expect(bob.page.getByText(`You left "${title}".`)).toBeVisible();
  await expect(bob.page.getByRole("list", { name: "Trips" }).getByText(title)).toHaveCount(0);
  expect((await bob.page.request.get(`/api/trips/${tripId}`)).status()).toBe(404);

  // Ann's page follows: Bob is gone from the list, with a notice.
  await expect(ann.page.getByRole("list", { name: "Shared with" }).getByRole("listitem")).toHaveCount(1);
  await expect(ann.page.getByRole("status").filter({ hasText: "Bob left the trip" })).toBeVisible();

  await ann.context.close();
  await bob.context.close();
});

test("a personal access token made in Settings works against the API until it is revoked", async ({ browser, playwright }) => {
  const ann = await person(browser);
  await signIn(ann.page, "Ann");
  await ann.page.goto("/settings");
  await expect(ann.page.getByRole("heading", { level: 2, name: "Access tokens" })).toBeVisible();
  await ann.page.getByLabel("Name of a new token").fill("e2e script");
  await ann.page.getByRole("button", { name: "Make a token" }).click();
  const shown = ann.page.getByLabel("The new token");
  await expect(shown).toHaveValue(/^tab_/);
  const secret = await shown.inputValue();
  await expect(ann.page.getByText("It will not be shown again")).toBeVisible();
  await expect(ann.page.getByLabel("For a chat client")).toContainText(`${SIGNIN_URL}/api/mcp`);
  await expect(ann.page.getByLabel("For a chat client")).toContainText(`Authorization: Bearer ${secret}`);

  // A script with the token, and no cookie: it sees Ann's trips.
  const script: APIRequestContext = await playwright.request.newContext({ baseURL: SIGNIN_URL });
  const asAnn = { Authorization: `Bearer ${secret}` };
  expect((await script.get("/api/trips", { headers: asAnn })).status()).toBe(200);

  await ann.page.getByRole("button", { name: "Done" }).click();
  await expect(ann.page.getByLabel("The new token")).toHaveCount(0);
  // Shown once: not after a reload either; the list says it has been used.
  await ann.page.reload();
  await expect(ann.page.getByText(secret)).toHaveCount(0);
  const row = ann.page.getByRole("list", { name: "Your tokens" }).getByRole("listitem").filter({ hasText: "e2e script" });
  await expect(row).toContainText("last used");
  await row.getByRole("button", { name: "Revoke e2e script" }).click();
  await ann.page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
  // Wait for the server's answer, not for the row: while the confirm dialog is
  // open the list behind it is hidden from roles, so the row "is gone" at once.
  await expect(ann.page.getByText('"e2e script" is revoked')).toBeVisible();
  await expect(row).toHaveCount(0);
  expect((await script.get("/api/trips", { headers: asAnn })).status()).toBe(401);

  await script.dispose();
  await ann.context.close();
});

test("someone who is not an admin reads the AI and tool server settings; the admin can change them", async ({ browser }) => {
  const ann = await person(browser);
  const bob = await person(browser);
  // Ann was the first ever to sign in (the first test), so she is the admin.
  await signIn(ann.page, "Ann");
  await signIn(bob.page, "Bob");
  const adminOnly = "Only an admin of this app can change these settings.";

  await bob.page.goto("/settings/ai");
  const bobAi = bob.page.getByRole("region", { name: "AI", exact: true });
  await expect(bobAi.getByText(adminOnly)).toBeVisible();
  await expect(bob.page.getByRole("button", { name: "Add a provider" })).toHaveCount(0);
  await expect(bob.page.getByLabel("Provider", { exact: true })).toHaveCount(0);
  const bobTools = bob.page.getByRole("region", { name: "Tool servers" });
  await expect(bobTools.getByText(adminOnly)).toBeVisible();
  await expect(bobTools).toContainText("The assistant uses no tool servers, so it cannot search the web.");
  await expect(bob.page.getByRole("button", { name: "Add a tool server" })).toHaveCount(0);

  await ann.page.goto("/settings/ai");
  await expect(ann.page.getByRole("button", { name: "Add a provider" })).toBeVisible();
  await expect(ann.page.getByRole("button", { name: "Add a tool server" })).toBeVisible();
  await expect(ann.page.getByText(adminOnly)).toHaveCount(0);

  await ann.context.close();
  await bob.context.close();
});

test("a conversation is shared with the trip: the member sees it, continues it, and each message keeps its author", async ({ browser }) => {
  const ann = await person(browser);
  const bob = await person(browser);
  await signIn(ann.page, "Ann");
  await signIn(bob.page, "Bob");
  const tripId = await newTrip(ann.page, "Talked over");
  const made = await ann.page.request.post(`/api/trips/${tripId}/places`, { data: { name: "Bath" }, headers: CSRF });
  expect(made.status(), await made.text()).toBe(200);

  // Ann asks the assistant from the brief (a page without a map: this file has no stand-in for map tiles).
  await openTrip(ann.page, tripId);
  await ann.page.getByRole("button", { name: "Assistant", exact: true }).click();
  const annPanel = ann.page.getByRole("dialog", { name: "Assistant" });
  await annPanel.getByRole("textbox", { name: "Message" }).fill("Star Bath");
  await annPanel.getByRole("button", { name: "Send" }).click();
  const annLog = annPanel.getByRole("log", { name: "Conversation" });
  await expect(annLog).toContainText("Gave Bath 3 stars (must see).", { timeout: 15_000 });
  await expect(annLog).toHaveAttribute("aria-busy", "false");

  // Not shared yet: Bob cannot see it, not even by its id.
  type Listed = { conversations: Array<{ id: string; title: string }> };
  expect((await bob.page.request.get(`/api/trips/${tripId}/conversations`)).status()).toBe(404);
  const conversationId = ((await (await ann.page.request.get(`/api/trips/${tripId}/conversations`)).json()) as Listed).conversations[0]!.id;
  expect((await bob.page.request.get(`/api/conversations/${conversationId}/messages`)).status()).toBe(404);

  // Shared: Bob opens the trip and finds the conversation, with its Undo.
  await shareWithBob(ann.page, tripId);
  await openTrip(bob.page, tripId);
  await bob.page.getByRole("button", { name: "Assistant", exact: true }).click();
  const bobPanel = bob.page.getByRole("dialog", { name: "Assistant" });
  const bobLog = bobPanel.getByRole("log", { name: "Conversation" });
  await expect(bobLog).toContainText("Star Bath");
  await expect(bobPanel.getByRole("button", { name: "Undo: Gave Bath 3 stars" })).toBeVisible();
  await bobPanel.getByRole("textbox", { name: "Message" }).fill("Give Bath 2 stars");
  await bobPanel.getByRole("button", { name: "Send" }).click();
  await expect(bobLog).toContainText("Gave Bath 2 stars", { timeout: 15_000 });
  await expect(bobLog).toHaveAttribute("aria-busy", "false");

  // Ann's open chat follows along without a reload.
  await expect(annLog).toContainText("Give Bath 2 stars");

  // One conversation, each message with the user who wrote it.
  type Thread = { messages: Array<{ role: string; author: { kind: string; label: string; userId?: string } }> };
  const thread = (await (await ann.page.request.get(`/api/conversations/${conversationId}/messages`)).json()) as Thread;
  const authors = thread.messages.filter((m) => m.role === "user").map((m) => m.author);
  expect(authors.map((a) => a.label)).toEqual(["Ann", "Bob"]);
  expect(new Set(authors.map((a) => a.userId)).size).toBe(2);
  expect(((await (await bob.page.request.get(`/api/trips/${tripId}/conversations`)).json()) as Listed).conversations.map((c) => c.id)).toEqual([conversationId]);

  await ann.context.close();
  await bob.context.close();
});

test("a shared conversation names who wrote each message, and Ann's panel follows Bob's question live", async ({ browser }) => {
  const ann = await person(browser);
  const bob = await person(browser);
  await signIn(ann.page, "Ann");
  await signIn(bob.page, "Bob");
  const tripId = await newTrip(ann.page, "Two voices");
  const made = await ann.page.request.post(`/api/trips/${tripId}/places`, { data: { name: "Bath" }, headers: CSRF });
  expect(made.status(), await made.text()).toBe(200);
  await shareWithBob(ann.page, tripId);

  await openTrip(ann.page, tripId);
  await ann.page.getByRole("button", { name: "Assistant", exact: true }).click();
  const annPanel = ann.page.getByRole("dialog", { name: "Assistant" });
  await annPanel.getByRole("textbox", { name: "Message" }).fill("Star Bath");
  await annPanel.getByRole("button", { name: "Send" }).click();
  const annLog = annPanel.getByRole("log", { name: "Conversation" });
  await expect(annLog).toContainText("Gave Bath 3 stars (must see).", { timeout: 15_000 });
  await expect(annLog).toHaveAttribute("aria-busy", "false");
  // Two members: every message says who wrote it, Ann's own too.
  await expect(annLog.getByText("Ann", { exact: true })).toBeVisible();

  await openTrip(bob.page, tripId);
  await bob.page.getByRole("button", { name: "Assistant", exact: true }).click();
  const bobPanel = bob.page.getByRole("dialog", { name: "Assistant" });
  const bobLog = bobPanel.getByRole("log", { name: "Conversation" });
  await expect(bobLog.getByText("Ann", { exact: true })).toBeVisible();
  // The list says who started it.
  await bobPanel.getByRole("button", { name: "Conversations", exact: true }).click();
  await expect(bobPanel.getByRole("region", { name: "Conversations" }).getByRole("button")).toHaveText([/Star Bath.*by Ann/]);
  await bobPanel.getByRole("button", { name: "Back to the conversation" }).click();
  await bobPanel.getByRole("textbox", { name: "Message" }).fill("Give Bath 2 stars");
  await bobPanel.getByRole("button", { name: "Send" }).click();
  await expect(bobLog).toContainText("Gave Bath 2 stars", { timeout: 15_000 });
  await expect(bobLog).toHaveAttribute("aria-busy", "false");

  // Ann's open panel: Bob's message under his name, and the answer, without a reload.
  await expect(annLog.getByText("Bob", { exact: true })).toBeVisible();
  await expect(annLog).toContainText("Gave Bath 2 stars");
  await expect(annLog).toHaveAttribute("aria-busy", "false");
  await expect(annPanel.getByRole("button", { name: "Send" })).toBeVisible();

  await ann.context.close();
  await bob.context.close();
});

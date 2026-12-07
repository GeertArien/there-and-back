// Sign-in mode (decision 51), on the second test server: people sign in with
// the fake identity provider, the first one gets the trip from before users,
// and the other sees it only once it is shared with them. The server's
// database is fresh per run and this test changes it for good, so it runs
// once per run (not with --repeat-each).
import { expect, test as base, type Browser, type BrowserContext, type Page } from "@playwright/test";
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

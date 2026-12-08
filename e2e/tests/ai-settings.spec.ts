// Settings → AI (a section of the Settings page) on a phone: add a provider with a key, see only "Key
// saved", replace the key and remove it, and test each against the fake
// endpoint the start script runs on localhost (no network). The key must
// never be in the page or in any answer from the server. The server keeps
// AI_PROVIDER=scripted, so the other tests' assistant is unaffected.
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { FAKE_AI_KEY, FAKE_AI_URL } from "../env";
import { Api, expect, signIn, test } from "./support";

/** Every /api answer the page received (the event and chat streams excepted), as text. */
function recordAnswers(page: Page): string[] {
  const bodies: string[] = [];
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/events") || url.pathname.endsWith("/chat")) return;
    try {
      bodies.push(await response.text());
    } catch {
      // A response without a body (204) or one already gone with its page.
    }
  });
  return bodies;
}

test("Settings → AI: a provider's key is write-only", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.createTrip("AI settings");
  await signIn(context, "Anna");
  const answers = recordAnswers(page);
  const name = `Fake endpoint ${randomUUID().slice(0, 8)}`;
  const wrongKey = `sk-e2e-wrong-${randomUUID()}`;

  await test.step("from the trip's gear to the AI section of the Settings page", async () => {
    await page.goto(`/trips/${tripId}`);
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "AI" })).toBeVisible();
    // This server runs the demo script (AI_PROVIDER=scripted): shown, not changeable.
    await expect(page.getByRole("region", { name: "AI", exact: true }).getByRole("note")).toContainText("AI_PROVIDER=scripted");
  });

  const row = page.getByRole("button", { name: `${name}: edit` });

  await test.step("add a provider with a key, after testing it", async () => {
    await page.getByRole("button", { name: "Add a provider" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a provider" });
    await sheet.getByRole("radio", { name: /OpenAI-compatible/ }).check();
    await sheet.getByRole("textbox", { name: "Name" }).fill(name);
    await sheet.getByRole("textbox", { name: "Address" }).fill(FAKE_AI_URL);
    await sheet.getByLabel("API key (optional)").fill(FAKE_AI_KEY);
    await sheet.getByRole("button", { name: "Test" }).click();
    await expect(sheet.getByRole("status")).toHaveText("The provider answered and lists 1 model.");
    await sheet.getByRole("button", { name: "Add" }).click();
    await expect(sheet).toBeHidden();
    await expect(row).toContainText("Key saved");
    await expect(row).toContainText("OpenAI-compatible · 127.0.0.1");
  });

  await test.step("the saved key is never shown again", async () => {
    await row.click();
    const sheet = page.getByRole("dialog", { name });
    await expect(sheet).toContainText("A key is saved. Type a new one to replace it.");
    await expect(sheet.getByLabel("API key (optional)")).toHaveValue("");
    // Testing without typing uses the saved key, on the server.
    await sheet.getByRole("button", { name: "Test" }).click();
    await expect(sheet.getByRole("status")).toHaveText("The provider answered and lists 1 model.");

    await test.step("replace it with a wrong one: the test says so in one sentence", async () => {
      await sheet.getByLabel("API key (optional)").fill(wrongKey);
      await expect(sheet).toContainText("The new key replaces the saved one when you save.");
      await sheet.getByRole("button", { name: "Test" }).click();
      await expect(sheet.getByRole("status")).toHaveText("The provider refused the key (HTTP 401).");
      await sheet.getByRole("button", { name: "Save" }).click();
      await expect(sheet).toBeHidden();
      await expect(row).toContainText("Key saved");
    });
  });

  await test.step("remove the key", async () => {
    await row.click();
    const sheet = page.getByRole("dialog", { name });
    await sheet.getByRole("button", { name: "Test" }).click();
    await expect(sheet.getByRole("status")).toHaveText("The provider refused the key (HTTP 401).");
    await sheet.getByRole("button", { name: "Remove key" }).click();
    await expect(sheet).toContainText("The saved key will be removed when you save.");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet).toBeHidden();
    await expect(row).toContainText("No key");

    await row.click();
    await page.getByRole("dialog", { name }).getByRole("button", { name: "Test" }).click();
    await expect(page.getByRole("dialog", { name }).getByRole("status")).toHaveText("The provider asks for a key (HTTP 401).");
  });

  await test.step("delete the provider, after a confirmation", async () => {
    const sheet = page.getByRole("dialog", { name });
    await sheet.getByRole("button", { name: "Remove provider" }).click();
    await page.getByRole("alertdialog", { name: `Remove ${name}?` }).getByRole("button", { name: "Remove" }).click();
    await expect(sheet).toBeHidden();
    await expect(row).toHaveCount(0);
  });

  await test.step("no key in the page or in any answer", async () => {
    const html = await page.content();
    for (const key of [FAKE_AI_KEY, wrongKey]) {
      expect(html).not.toContain(key);
      for (const body of answers) expect(body).not.toContain(key);
    }
    expect(answers.some((b) => b.includes('"hasKey":true'))).toBe(true);
  });
  await api.dispose();
});

// Settings → Tool servers on a phone, against the small MCP server the start
// script runs on localhost (no network): add it with its key after a Test,
// see only "Key saved", then let the assistant use one of its tools in the
// chat, and remove it again. The key must never be in the page or in any
// answer from the server.
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { PORT, TOOL_SERVER_KEY, TOOL_SERVER_URL } from "../env";
import { Api, closeAssistant, expect, openAssistant, reply, send, signIn, test } from "./support";

/** Every /api answer the page received (the event stream excepted), as text. */
function recordAnswers(page: Page): string[] {
  const bodies: string[] = [];
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/events")) return;
    try {
      bodies.push(await response.text());
    } catch {
      // A response without a body (204), or a stream still open when its page went.
    }
  });
  return bodies;
}

test("Settings → Tool servers: a server's tools reach the assistant, its key is write-only", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.createTrip("Tool servers");
  await signIn(context, "Anna");
  const answers = recordAnswers(page);
  const name = `Search gateway ${randomUUID().slice(0, 8)}`;
  const wrongKey = `tsk-e2e-wrong-${randomUUID()}`;
  const row = page.getByRole("button", { name: `${name}: edit` });

  await test.step("/settings/tools opens the page at the Tool servers section", async () => {
    await page.goto("/settings/tools");
    await expect(page.getByRole("heading", { level: 2, name: "Tool servers" })).toBeFocused();
    // This server runs the demo (AI_PROVIDER=scripted): its built-in search is shown, not changeable.
    await expect(page.getByRole("region", { name: "Tool servers" }).getByRole("note")).toContainText("built-in tool server with fixed UK search results");
  });

  await test.step("an address where nothing answers: one plain sentence", async () => {
    await page.getByRole("button", { name: "Add a tool server" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a tool server" });
    await sheet.getByRole("textbox", { name: "Address" }).fill(`http://127.0.0.1:${PORT + 5}/mcp`);
    await sheet.getByRole("button", { name: "Test" }).click();
    await expect(sheet.getByRole("status")).toHaveText(new RegExp(`^Could not reach the tool server at 127\\.0\\.0\\.1:${PORT + 5}`));
  });

  await test.step("the right address with a wrong key, then the right one; Test lists the tools", async () => {
    const sheet = page.getByRole("dialog", { name: "Add a tool server" });
    await sheet.getByRole("textbox", { name: "Name" }).fill(name);
    await sheet.getByRole("textbox", { name: "Address" }).fill(TOOL_SERVER_URL);
    await sheet.getByLabel("Key (optional)").fill(wrongKey);
    await sheet.getByRole("button", { name: "Test" }).click();
    await expect(sheet.getByRole("status")).toHaveText("The tool server refused the key (HTTP 401).");
    await sheet.getByLabel("Key (optional)").fill(TOOL_SERVER_KEY);
    await sheet.getByRole("button", { name: "Test" }).click();
    await expect(sheet.getByRole("status")).toHaveText(
      "The server answered and offers 2 tools: search_searxng_web_search, search_web_url_read.",
    );
    await sheet.getByRole("button", { name: "Add" }).click();
    await expect(sheet).toBeHidden();
    await expect(row).toContainText("Key saved");
    await expect(row).toContainText(new URL(TOOL_SERVER_URL).host);
  });

  await test.step("the saved key is never shown again; Test uses it on the server", async () => {
    await row.click();
    const sheet = page.getByRole("dialog", { name });
    await expect(sheet).toContainText("Key saved. Type a new one to replace it.");
    await expect(sheet.getByLabel("Key (optional)")).toHaveValue("");
    await sheet.getByRole("button", { name: "Test" }).click();
    await expect(sheet.getByRole("status")).toContainText("offers 2 tools");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    // The Test is remembered: the row lists the tools the assistant gets.
    await expect(row).toContainText("Tools: search_searxng_web_search, search_web_url_read");
  });

  await test.step("the assistant reads a page with the server's tool, at once (no restart)", async () => {
    await page.goto(`/trips/${tripId}`);
    const panel = await openAssistant(page);
    await send(panel, "read https://yorkminster.org/");
    await reply(panel, "The page says: # York Minster – official site One of the largest Gothic cathedrals in northern Europe");
    await closeAssistant(page);
  });

  await test.step("removed, its tool is gone from the next message", async () => {
    await page.goto("/settings/tools");
    await row.click();
    const sheet = page.getByRole("dialog", { name });
    await sheet.getByRole("button", { name: "Remove tool server" }).click();
    await page.getByRole("alertdialog", { name: `Remove ${name}?` }).getByRole("button", { name: "Remove" }).click();
    await expect(sheet).toBeHidden();
    await expect(row).toHaveCount(0);

    await page.goto(`/trips/${tripId}`);
    const panel = await openAssistant(page);
    await send(panel, "read https://yorkminster.org/");
    await reply(panel, "No tool to read web pages is available right now.");
    await closeAssistant(page);
  });

  await test.step("no key in the page or in any answer", async () => {
    const html = await page.content();
    for (const key of [TOOL_SERVER_KEY, wrongKey]) {
      expect(html).not.toContain(key);
      for (const body of answers) expect(body).not.toContain(key);
    }
    expect(answers.some((b) => b.includes('"hasKey":true'))).toBe(true);
  });
  await api.dispose();
});

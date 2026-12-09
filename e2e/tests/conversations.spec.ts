// Stored conversations (decision 58): the chat is kept on the server, so a
// reload, a new tab or another person on the trip finds the same thread,
// with the assistant's changes still undoable from it. The sign-in mode
// version (two signed-in users) is in signin.spec.ts.
import { request } from "@playwright/test";
import { BASE_URL, TOKEN } from "../env";
import { Api, closeAssistant, expect, newPerson, openAssistant, reply, send, signIn, test } from "./support";

/** A trip with one place, Bath; their ids. */
async function tripWithBath(title: string): Promise<{ api: Api; tripId: string; placeId: string }> {
  const api = await Api.as("Setup");
  const tripId = await api.createTrip(title);
  const rest = await request.newContext({ baseURL: `${BASE_URL}/api/`, extraHTTPHeaders: { Authorization: `Bearer ${TOKEN}`, "X-Actor": "Setup" } });
  const made = await rest.post(`trips/${tripId}/places`, { data: { name: "Bath" } });
  expect(made.ok(), await made.text()).toBe(true);
  const placeId = ((await made.json()) as { place: { id: string } }).place.id;
  await rest.dispose();
  return { api, tripId, placeId };
}

test("the thread and its Undo survive a reload and a new tab; another person continues it", async ({ page, context, browser }) => {
  const { api, tripId, placeId } = await tripWithBath("Kept chats");
  await signIn(context, "Anna");
  await page.goto(`/trips/${tripId}/route/places/${placeId}`);
  await expect(page.getByRole("heading", { level: 2, name: "Bath" })).toBeVisible();

  const panel = await openAssistant(page);
  await send(panel, "Star Bath");
  await reply(panel, "Gave Bath 3 stars (must see).");
  await expect(panel.getByRole("button", { name: "Undo: Gave Bath 3 stars" })).toBeVisible();

  // Stored with the page it was sent from, and titled from the message.
  const rest = await request.newContext({ baseURL: `${BASE_URL}/api/`, extraHTTPHeaders: { Authorization: `Bearer ${TOKEN}` } });
  const listed = (await (await rest.get(`trips/${tripId}/conversations`)).json()) as { conversations: Array<{ id: string; title: string; messageCount: number }> };
  expect(listed.conversations).toEqual([expect.objectContaining({ title: "Star Bath", messageCount: 2 })]);
  const conversationId = listed.conversations[0]!.id;
  const thread = (await (await rest.get(`conversations/${conversationId}/messages`)).json()) as {
    messages: Array<{ role: string; author: { label: string }; context: unknown }>;
  };
  expect(thread.messages.map((m) => [m.role, m.author.label])).toEqual([
    ["user", "Anna"],
    ["assistant", "Assistant"],
  ]);
  expect(thread.messages[0]!.context).toEqual({ view: "place", placeId });

  // Reload: the thread is still there, and its change can still be undone.
  await page.reload();
  const again = await openAssistant(page);
  const log = again.getByRole("log", { name: "Conversation" });
  await expect(log).toContainText("Star Bath");
  await expect(log).toContainText("Gave Bath 3 stars (must see).");
  await expect(again.getByRole("button", { name: "Undo: Gave Bath 3 stars" })).toBeVisible();
  await closeAssistant(page);

  // A new tab has nothing of this tab's own copy: what it shows comes from the server.
  const tab = await context.newPage();
  await tab.goto(`/trips/${tripId}/route/places/${placeId}`);
  const inTab = await openAssistant(tab);
  await expect(inTab.getByRole("log", { name: "Conversation" })).toContainText("Gave Bath 3 stars (must see).");
  await inTab.getByRole("button", { name: "Undo: Gave Bath 3 stars" }).click();
  await expect(inTab.getByRole("group", { name: "Change: Gave Bath 3 stars" })).toContainText("Undone");
  await expect.poll(async () => (await api.place(placeId)).stars).toBe(0);
  await tab.close();

  // Ben, on his own phone, finds the conversation and carries on in it.
  const ben = await newPerson(browser, "Ben");
  await ben.page.goto(`/trips/${tripId}/route/places/${placeId}`);
  const bens = await openAssistant(ben.page);
  await expect(bens.getByRole("log", { name: "Conversation" })).toContainText("Star Bath");
  await expect(bens.getByRole("group", { name: "Change: Gave Bath 3 stars" })).toContainText("Undone");
  await send(bens, "Give Bath 2 stars");
  await reply(bens, "Gave Bath 2 stars");

  // Anna's chat follows along without a reload.
  const annas = await openAssistant(page);
  await expect(annas.getByRole("log", { name: "Conversation" })).toContainText("Give Bath 2 stars");
  const after = (await (await rest.get(`conversations/${conversationId}/messages`)).json()) as { messages: Array<{ role: string; author: { label: string } }> };
  expect(after.messages.filter((m) => m.role === "user").map((m) => m.author.label)).toEqual(["Anna", "Ben"]);

  // A new conversation leaves the old one on the server, for everyone.
  await annas.getByRole("button", { name: "New conversation" }).click();
  await expect(annas.getByRole("log", { name: "Conversation" })).toHaveCount(0);
  expect(((await (await rest.get(`trips/${tripId}/conversations`)).json()) as { conversations: unknown[] }).conversations).toHaveLength(1);

  await ben.context.close();
  await rest.dispose();
  await api.dispose();
});

/** Starts a conversation about the whole trip through the chat route, as `actor`; its id. */
async function talk(tripId: string, actor: string, message: string): Promise<string> {
  const rest = await request.newContext({ baseURL: `${BASE_URL}/api/`, extraHTTPHeaders: { Authorization: `Bearer ${TOKEN}`, "X-Actor": actor } });
  const stream = await (await rest.post(`trips/${tripId}/chat`, { data: { message } })).text();
  expect(stream).toContain("event: done");
  await rest.dispose();
  return /"conversationId":"([^"]+)"/.exec(stream)![1]!;
}

/** The trip's conversations as the server lists them. */
async function listed(tripId: string): Promise<Array<{ title: string; subject: { type: string; id: string | null } }>> {
  const rest = await request.newContext({ baseURL: `${BASE_URL}/api/`, extraHTTPHeaders: { Authorization: `Bearer ${TOKEN}` } });
  const body = (await (await rest.get(`trips/${tripId}/conversations`)).json()) as { conversations: Array<{ title: string; subject: { type: string; id: string | null } }> };
  await rest.dispose();
  return body.conversations;
}

test("several conversations: the list, switching, and a reload keeps the one this device had open", async ({ page, context }) => {
  const { api, tripId } = await tripWithBath("Two chats");
  await talk(tripId, "Anna", "Star Bath");
  await talk(tripId, "Anna", "Give Bath 2 stars");
  await signIn(context, "Anna");
  await page.goto(`/trips/${tripId}/route/brief`);

  // The trip's latest opens first, its title in the header.
  const panel = await openAssistant(page);
  await expect(panel.getByRole("heading", { name: "Give Bath 2 stars" })).toBeVisible();
  await expect(panel.getByText("Looking at: the brief")).toBeVisible();

  // The list, newest first, with who started each; pick the older one.
  await panel.getByRole("button", { name: "Conversations", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "Conversations" })).toBeVisible();
  const rows = panel.getByRole("region", { name: "Conversations" }).getByRole("button");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Give Bath 2 stars");
  await expect(rows.nth(1)).toContainText("Star Bath");
  await expect(rows.nth(1)).toContainText("by Anna");
  await rows.nth(1).click();
  await expect(panel.getByRole("heading", { name: "Star Bath" })).toBeVisible();
  await expect(panel.getByRole("log", { name: "Conversation" })).toContainText("Gave Bath 3 stars (must see).");

  // A reload, and the panel opens on the one picked here.
  await page.reload();
  const again = await openAssistant(page);
  await expect(again.getByRole("heading", { name: "Star Bath" })).toBeVisible();
  await expect(again.getByRole("log", { name: "Conversation" })).toContainText("Gave Bath 3 stars (must see).");
  await api.dispose();
});

test("about a place: started from its page, the places-to-eat question, its ideas by kind; rename, summarise, delete", async ({ page, context }) => {
  const { api, tripId, placeId } = await tripWithBath("Bath research");
  await talk(tripId, "Ben", "Star Bath");
  await signIn(context, "Anna");
  await page.goto(`/trips/${tripId}/route/places/${placeId}`);
  await expect(page.getByRole("heading", { level: 2, name: "Bath" })).toBeVisible();
  const panel = page.getByRole("dialog", { name: "Assistant" });

  await test.step("the place's own entry starts a conversation about it, with three questions", async () => {
    await page.getByRole("button", { name: "Ask the assistant about Bath" }).click();
    await expect(panel.getByRole("heading", { name: "New conversation" })).toBeVisible();
    await expect(panel.getByText("About Bath", { exact: true })).toBeVisible();
    for (const name of ["Places to eat", "Things to see and do", "Public transport"]) await expect(panel.getByRole("button", { name, exact: true })).toBeVisible();
    // The flows plan the whole trip; they are not offered here.
    await expect(panel.getByRole("button", { name: "Brief interview" })).toHaveCount(0);
    await expect(panel.getByText("Looking at: Bath")).toBeVisible();

    await panel.getByRole("button", { name: "Places to eat", exact: true }).click();
    await reply(panel, "two ideas to Bath");
    await expect(panel.getByRole("heading", { name: "Places to eat in Bath" })).toBeVisible();
    expect((await listed(tripId))[0]).toMatchObject({ title: "Places to eat in Bath", subject: { type: "place", id: placeId } });
    await closeAssistant(page);
  });

  await test.step("the ideas it saved; one marked Eat goes under its heading", async () => {
    const ideas = page.getByRole("list", { name: "Ideas for Bath" });
    await expect(ideas.getByRole("listitem")).toHaveCount(2);
    // The scripted assistant saves what it finds without a kind; the form gives one.
    await page.getByRole("button", { name: "Actions for Thermae Bath Spa" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await page.getByLabel("Kind").selectOption("eat");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(ideas.getByRole("heading", { level: 4, name: "Eat" })).toBeVisible();
    await expect(ideas.getByRole("listitem").first()).toContainText("Eat");
    await expect(ideas.getByRole("listitem").first()).toContainText("Thermae Bath Spa");
    await expect(ideas.getByRole("heading", { level: 4, name: "Other" })).toBeVisible();
  });

  await test.step("the list puts this place's conversations first", async () => {
    await openAssistant(page);
    await expect(panel.getByRole("heading", { name: "Places to eat in Bath" })).toBeVisible();
    await panel.getByRole("button", { name: "Conversations", exact: true }).click();
    const about = panel.getByRole("region", { name: "About Bath" });
    await expect(about.getByRole("button")).toHaveText([/Places to eat in Bath/]);
    await expect(panel.getByRole("region", { name: "Other conversations" }).getByRole("button")).toHaveText([/Star Bath.*by Ben/]);
    await expect(panel.getByRole("button", { name: "New conversation about Bath" })).toBeVisible();
    await about.getByRole("button").click();
  });

  await test.step("rename", async () => {
    await panel.getByRole("button", { name: "Conversation actions" }).click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    const dialog = page.getByRole("dialog", { name: "Rename this conversation" });
    await dialog.getByRole("textbox").fill("Lunch in Bath");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(panel.getByRole("heading", { name: "Lunch in Bath" })).toBeVisible();
  });

  await test.step("summarise older messages: the marker, and one line", async () => {
    await panel.getByRole("button", { name: "Conversation actions" }).click();
    await expect(page.getByRole("menuitem", { name: /Summarise older messages/ })).toContainText("you still see everything");
    await page.getByRole("menuitem", { name: /Summarise older messages/ }).click();
    const log = panel.getByRole("log", { name: "Conversation" });
    await expect(log).toContainText("Summarised. From now on the assistant reads a summary");
    await expect(log.getByRole("separator", { name: "Older messages above are summarised for the assistant." })).toBeAttached();
    // Still all there.
    await expect(log).toContainText("two ideas to Bath");
  });

  await test.step("delete, after saying it cannot be undone and is gone for everyone", async () => {
    await panel.getByRole("button", { name: "Conversation actions" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Delete this conversation?" });
    await expect(confirm).toContainText("removed for everyone on the trip, and this cannot be undone");
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(panel.getByRole("status")).toContainText("Deleted “Lunch in Bath”.");
    await expect(panel.getByRole("region", { name: "About Bath" })).toHaveCount(0);
    expect((await listed(tripId)).map((c) => c.title)).toEqual(["Star Bath"]);
  });
  await api.dispose();
});

test("Ben's question and its answer reach Anna's open conversation, with his name, without a reload", async ({ page, context, browser }) => {
  const { api, tripId } = await tripWithBath("Asked together");
  await talk(tripId, "Anna", "Star Bath");
  await signIn(context, "Anna");
  await page.goto(`/trips/${tripId}/route/brief`);
  const annas = await openAssistant(page);
  const log = annas.getByRole("log", { name: "Conversation" });
  await expect(log).toContainText("Gave Bath 3 stars (must see).");

  const ben = await newPerson(browser, "Ben");
  await ben.page.goto(`/trips/${tripId}/route/brief`);
  const bens = await openAssistant(ben.page);
  // Anna's message carries her name on Ben's screen: she is someone else to him.
  await expect(bens.getByRole("log", { name: "Conversation" }).getByText("Anna", { exact: true })).toBeVisible();
  await send(bens, "Give Bath 2 stars");
  await reply(bens, "Gave Bath 2 stars");

  await expect(log).toContainText("Give Bath 2 stars");
  await expect(log.getByText("Ben", { exact: true })).toBeVisible();
  // Anna's own message stays without a name on her screen (single-user mode, no members).
  await expect(log.getByText("Anna", { exact: true })).toHaveCount(0);
  await expect(log).toHaveAttribute("aria-busy", "false");
  await ben.context.close();
  await api.dispose();
});

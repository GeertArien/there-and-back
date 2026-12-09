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

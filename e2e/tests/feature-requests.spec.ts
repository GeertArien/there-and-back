// A feature request on a phone (decision 54): the server runs with
// FEATURE_REQUESTS_REPO set, and a tool server offering GitHub-like issue
// tools is added for this test only (the start script runs it on localhost,
// no network). The scripted assistant searches, shows a draft and files
// nothing; only after "yes" in the next message does it file the issue and
// give its link.
import { randomUUID } from "node:crypto";
import { FEATURE_REQUESTS_REPO, ISSUE_SERVER_KEY, ISSUE_SERVER_URL } from "../env";
import { Api, closeAssistant, expect, openAssistant, reply, send, signIn, test } from "./support";

test("a wish the app cannot meet becomes a feature request, filed only after a yes", async ({ page, context }) => {
  const api = await Api.as("Setup");
  const tripId = await api.createTrip("Feature request");
  // A wish of its own per run, so a repeated run against the same server never finds its own earlier issue.
  const wish = `show the weather forecast ${randomUUID().slice(0, 8)}`;
  const serverId = await api.addToolServer({ name: `GitHub ${randomUUID().slice(0, 8)}`, url: ISSUE_SERVER_URL, apiKey: ISSUE_SERVER_KEY });
  try {
    await signIn(context, "Anna");
    await page.goto(`/trips/${tripId}`);
    const panel = await openAssistant(page);
    const log = panel.getByRole("log", { name: "Conversation" });

    await test.step("the first answer searches, says the app cannot, and shows a draft without filing it", async () => {
      await send(panel, `I wish it could ${wish}.`);
      await reply(panel, "Shall I file it?");
      await expect(log).toContainText(`This app cannot ${wish} yet. I can file a feature request in ${FEATURE_REQUESTS_REPO}.`);
      await expect(log).toContainText("Requested through the app by Anna");
      await expect(log).not.toContainText("Filed:");
    });

    await test.step("yes files it in the configured repository and gives the link", async () => {
      await send(panel, "Yes, please.");
      await reply(panel, new RegExp(`Filed: https://github\\.com/${FEATURE_REQUESTS_REPO}/issues/\\d+`));
    });
    await closeAssistant(page);
  } finally {
    await api.removeToolServer(serverId);
    await api.dispose();
  }
});

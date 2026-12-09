import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationMessages, undoChange, type MessageView } from "@/lib/api";
import { settingsStore, type KeyValueStorage } from "@/lib/stores/settings";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { NOTICES } from "./chat-state";
import { ChatSession, storageKey, type ChatDeps } from "./chat-session";
import { streamChat } from "./stream";
import { sse, sseResponse } from "./testing";

class MemoryStorage implements KeyValueStorage {
  values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

let storage: MemoryStorage;
let deps: ChatDeps & { onTripChanged: ReturnType<typeof vi.fn>; onUnavailable: ReturnType<typeof vi.fn> };

beforeEach(() => {
  settingsStore.save({ name: "Ann", token: "" });
  storage = new MemoryStorage();
  // The real API functions, over a fake fetch.
  deps = {
    stream: streamChat,
    undo: (tripId, changeId) => undoChange(tripId, changeId),
    storage,
    onTripChanged: vi.fn(),
    onUnavailable: vi.fn(),
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The server: each chat request is answered by the next of `answers`. */
function server(answers: Array<(req: SentRequest) => Response>, other: (req: SentRequest) => Response | null = () => null) {
  let n = 0;
  return fakeFetch((req) => {
    if (req.url.endsWith("/chat") && req.method === "POST") {
      const answer = answers[n++];
      if (!answer) throw new Error("No answer left for the chat request");
      return answer(req);
    }
    return other(req) ?? json(404, { error: { code: "not_found", message: "Not here." } });
  });
}

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true));
const lines = (s: ChatSession) => s.state.items.map((i) => ("text" in i ? i.text : `${i.summary} [${i.undo.status}]`));

const BRIEF_RUN = [
  sse("conversation", { conversationId: "c1" }),
  sse("tool-call", { id: "1", name: "update_brief" }),
  sse("change", { changeId: "ch1", summary: "Updated the brief" }),
  sse("tool-result", { id: "1", name: "update_brief", ok: true }),
  sse("text", { delta: "Saved." }),
  sse("done", { reason: "end" }),
];

describe("a chat session", () => {
  it("runs a flow, sends the conversation id back next time, and refetches the trip on changes and at the end", async () => {
    const { sent } = server([() => sseResponse(BRIEF_RUN), () => sseResponse([sse("conversation", { conversationId: "c1" }), sse("done", { reason: "end" })])]);
    const s = new ChatSession("t1", deps);
    expect(s.startFlow({ name: "brief_interview", title: "Brief interview" })).toBe(true);
    expect(s.startFlow({ name: "generate_options", title: "Generate options" })).toBe(false); // one at a time
    await until(() => !s.state.running);
    expect(sent[0]!.body).toEqual({ flow: "brief_interview" });
    expect(lines(s)).toEqual(["Brief interview", "Updated the brief [idle]", "Saved."]);
    expect(deps.onTripChanged).toHaveBeenCalledTimes(2); // the change, and done

    s.setDraft("  Three nights  ");
    expect(s.send(s.state.draft)).toBe(true);
    expect(s.state.draft).toBe("");
    await until(() => !s.state.running);
    expect(sent[1]!.body).toEqual({ message: "Three nights", conversationId: "c1" });
  });

  it("undoes one change; a 409 shows the server's sentence and keeps the button", async () => {
    const { sent } = server([() => sseResponse(BRIEF_RUN)], (req) => {
      if (req.url !== "/api/trips/t1/undo") return null;
      const { changeId } = req.body as { changeId: string };
      return changeId === "ch1"
        ? json(200, { undone: { id: "ch1", summary: "Updated the brief" }, trip: null, itineraries: [] })
        : json(409, { error: { code: "conflict", message: "A later change touched the same part; undo that first." } });
    });
    const s = new ChatSession("t1", deps);
    s.startFlow({ name: "brief_interview", title: "Brief interview" });
    await until(() => !s.state.running);
    deps.onTripChanged.mockClear();

    const item = s.state.items.find((i) => i.kind === "change")!;
    await s.undo(item.id);
    expect(sent.at(-1)).toMatchObject({ method: "POST", url: "/api/trips/t1/undo", body: { changeId: "ch1" } });
    expect(lines(s)[1]).toBe("Updated the brief [undone]");
    expect(deps.onTripChanged).toHaveBeenCalledTimes(1);
    await s.undo(item.id); // already undone: nothing sent
    expect(sent.filter((r) => r.url.endsWith("/undo"))).toHaveLength(1);

    // Pretend the line were another change, which the server refuses.
    const blocked = new ChatSession("t1", { ...deps, storage: null });
    blocked["setState"]({ items: [{ kind: "change", id: 1, changeId: "ch0", summary: "Created A", undo: { status: "idle" } }], nextId: 2 });
    await blocked.undo(1);
    expect(blocked.state.items[0]).toMatchObject({ undo: { status: "refused", message: "A later change touched the same part; undo that first." } });
  });

  it("a 409 or 503 before the stream puts the message back in the box and says why", async () => {
    server([
      () => json(409, { error: { code: "conflict", message: "busy" } }),
      () => json(503, { error: { code: "unavailable", message: "none" } }),
    ]);
    const s = new ChatSession("t1", deps);
    s.send("Hello");
    await until(() => !s.state.running);
    expect(s.state.draft).toBe("Hello");
    expect(lines(s)).toEqual(["The assistant is still answering in this conversation. Wait a moment, then send again."]);
    s.send("Hello");
    await until(() => !s.state.running);
    expect(lines(s).at(-1)).toBe("The assistant is not available on this server right now.");
    expect(deps.onUnavailable).toHaveBeenCalled();
  });

  it("Stop aborts the request; the changes so far stay listed", async () => {
    const { fn } = server([() => sseResponse([sse("conversation", { conversationId: "c1" }), sse("change", { changeId: "ch1", summary: "Created A" })], "hang")]);
    const s = new ChatSession("t1", deps);
    s.send("Make options");
    await until(() => s.state.items.some((i) => i.kind === "change"));
    s.stop();
    await until(() => !s.state.running);
    expect(lines(s)).toEqual(["Make options", "Created A [idle]", NOTICES.stopped]);
    expect((fn.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(true);
  });

  it("a connection that drops mid-answer says so in one line", async () => {
    server([() => sseResponse([sse("conversation", { conversationId: "c1" }), sse("text", { delta: "Half" })], "break")]);
    const s = new ChatSession("t1", deps);
    s.send("go");
    await until(() => !s.state.running);
    expect(lines(s)).toEqual(["go", "Half", NOTICES.dropped]);
  });

  it("keeps the thread in sessionStorage, and a new session for the trip picks it up", async () => {
    server([() => sseResponse(BRIEF_RUN)]);
    const s = new ChatSession("t1", deps);
    s.startFlow({ name: "brief_interview", title: "Brief interview" });
    await until(() => !s.state.running);
    await until(() => storage.getItem(storageKey("t1"))?.includes("Saved.") ?? false);

    const again = new ChatSession("t1", deps);
    expect(again.state.conversationId).toBe("c1");
    expect(lines(again)).toEqual(lines(s));
    expect(new ChatSession("t2", deps).state.items).toEqual([]);
  });

  it("after the server forgot the conversation, carries on in the new one and says so", async () => {
    storage.setItem(storageKey("t1"), JSON.stringify({ v: 1, conversationId: "old", items: [{ kind: "user", id: 1, text: "Earlier" }], running: false }));
    const { sent } = server([() => sseResponse([sse("conversation", { conversationId: "new" }), sse("text", { delta: "Hi" }), sse("done", { reason: "end" })])]);
    const s = new ChatSession("t1", deps);
    s.send("Still there?");
    await until(() => !s.state.running);
    expect(sent[0]!.body).toMatchObject({ conversationId: "old" });
    expect(s.state.conversationId).toBe("new");
    expect(lines(s)).toEqual(["Earlier", NOTICES.forgotten, "Still there?", "Hi"]);
  });

  it("New conversation clears the thread and starts afresh, leaving the old one on the server for the others", async () => {
    const { sent } = server([() => sseResponse(BRIEF_RUN)]);
    const s = new ChatSession("t1", deps);
    s.startFlow({ name: "brief_interview", title: "Brief interview" });
    await until(() => !s.state.running);
    s.newConversation();
    expect(s.state).toMatchObject({ conversationId: null, items: [], running: false, draft: "" });
    // Remembered as a fresh start, so a reload does not bring the old one back.
    expect(JSON.parse(storage.getItem(storageKey("t1"))!)).toMatchObject({ conversationId: null, items: [], fresh: true });
    expect(sent.some((r) => r.method === "DELETE")).toBe(false);
  });

  it("reads the stored thread from the server: its own conversation, else the trip's latest; Undo state from the change log", async () => {
    const stored: MessageView[] = [
      { id: "m1", seq: 1, role: "user", status: "done", author: { kind: "person", label: "Bob" }, text: "Add Bath", flow: null, context: { view: "places" }, parts: [], doneReason: null, error: null, createdAt: "2026-12-01T10:00:00.000Z" },
      {
        id: "m2",
        seq: 2,
        role: "assistant",
        status: "done",
        author: { kind: "ai", label: "Assistant" },
        text: "Added it.",
        flow: null,
        context: null,
        parts: [
          { type: "tool", id: "1", name: "add_stop", ok: true },
          { type: "change", changeId: "ch1", summary: "Added Bath", undone: true },
          { type: "text", text: "Added it." },
        ],
        doneReason: "end",
        error: null,
        createdAt: "2026-12-01T10:00:01.000Z",
      },
      { id: "m3", seq: 3, role: "summary", status: "done", author: { kind: "person", label: "Bob" }, text: "Summary.", flow: null, context: null, parts: [], doneReason: "manual", error: null, createdAt: "2026-12-01T10:00:02.000Z" },
      { id: "m4", seq: 4, role: "user", status: "done", author: { kind: "person", label: "Ann" }, text: "And Wells?", flow: null, context: null, parts: [], doneReason: null, error: null, createdAt: "2026-12-01T10:00:03.000Z" },
      { id: "m5", seq: 5, role: "assistant", status: "interrupted", author: { kind: "ai", label: "Assistant" }, text: "", flow: null, context: null, parts: [], doneReason: "aborted", error: null, createdAt: "2026-12-01T10:00:04.000Z" },
    ];
    server([], (req) => {
      if (req.url === "/api/trips/t1/conversations") return json(200, { conversations: [{ id: "c9" }] });
      if (req.url === "/api/conversations/c9/messages") return json(200, { conversation: { id: "c9" }, messages: stored, hasMore: false });
      return null;
    });
    const s = new ChatSession("t1", {
      ...deps,
      load: (id) => conversationMessages(id),
      latest: async () => "c9",
    });
    await until(() => s.state.conversationId === "c9");
    expect(lines(s)).toEqual(["Add Bath", "Added Bath [undone]", "Added it.", NOTICES.summary, "And Wells?", NOTICES.stopped]);

    // A conversation someone else deleted clears the thread.
    server([], () => json(404, { error: { code: "not_found", message: "No conversation." } }));
    s.onConversationEvent({ conversationId: "c9", kind: "deleted" });
    await until(() => s.state.conversationId === null);
    expect(s.state.items).toEqual([]);
  });

  it("knows which live notices it already shows: its listed changes, and the assistant's while running", async () => {
    server([() => sseResponse([sse("conversation", { conversationId: "c1" }), sse("change", { changeId: "ch1", summary: "A" })], "hang")]);
    const s = new ChatSession("t1", deps);
    const ai = { kind: "ai", label: "Assistant" };
    expect(s.shows({ tripId: "t1", changeId: "x", actor: ai })).toBe(false);
    s.send("go");
    await until(() => s.state.items.length === 2);
    expect(s.shows({ tripId: "t1", changeId: "x", actor: ai })).toBe(true);
    expect(s.shows({ tripId: "t1", changeId: "x", actor: { kind: "person", label: "Ben" } })).toBe(false);
    expect(s.shows({ tripId: "t2", changeId: "x", actor: ai })).toBe(false);
    s.stop();
    await until(() => !s.state.running);
    expect(s.shows({ tripId: "t1", changeId: "ch1", actor: ai })).toBe(true);
    expect(s.shows({ tripId: "t1", changeId: "x", actor: ai })).toBe(false);
  });
});

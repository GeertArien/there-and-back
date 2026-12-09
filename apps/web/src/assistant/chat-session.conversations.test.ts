// The chat session with several stored conversations (decision 61): which
// one opens, starting one about a place, rename, delete and compact, older
// messages, and what someone else does in the same conversation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compactConversation,
  conversationMessages,
  createConversation,
  deleteConversation,
  renameConversation,
  undoChange,
  type ConversationView,
  type MessageView,
} from "@/lib/api";
import { settingsStore, type KeyValueStorage } from "@/lib/stores/settings";
import { fakeFetch, json, type SentRequest } from "@/lib/testing/fake-fetch";
import { NOTICES } from "./chat-state";
import { CONVERSATION_SENTENCES, ChatSession, type ChatDeps } from "./chat-session";
import { rememberedKey } from "./conversations";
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

const AT = "2026-12-09T10:00:00.000Z";
function conversation(id: string, extra: Partial<ConversationView> = {}): ConversationView {
  return {
    id,
    tripId: "t1",
    title: `Title ${id}`,
    subject: { type: "trip", id: null, name: "UK", exists: true },
    createdBy: { kind: "person", label: "Ann" },
    createdAt: AT,
    lastMessageAt: AT,
    messageCount: 2,
    busy: false,
    ...extra,
  };
}
const aboutBath = { type: "place" as const, id: "p-bath", name: "Bath", exists: true };
const said = (seq: number, text: string, label = "Ann"): MessageView => ({
  id: `m${seq}`,
  seq,
  role: "user",
  status: "done",
  author: { kind: "person", label },
  text,
  flow: null,
  context: null,
  parts: [],
  doneReason: null,
  error: null,
  createdAt: AT,
});
const answered = (seq: number, text: string): MessageView => ({ ...said(seq, ""), role: "assistant", author: { kind: "ai", label: "Assistant" }, text, parts: [{ type: "text", text }], doneReason: "end" });

let tab: MemoryStorage;
let device: MemoryStorage;
let threads: Map<string, MessageView[]>;
let list: ConversationView[];
let sent: SentRequest[];
let answer: (req: SentRequest) => Response | null;

function deps(): ChatDeps {
  return {
    stream: streamChat,
    undo: (tripId, changeId) => undoChange(tripId, changeId),
    storage: tab,
    device,
    load: (id, before) => conversationMessages(id, undefined, before === undefined ? {} : { before }),
    list: async () => list,
    create: (tripId, input) => createConversation(tripId, input),
    rename: (id, title) => renameConversation(id, title),
    remove: (id) => deleteConversation(id),
    compact: (id) => compactConversation(id),
    isMe: (a) => a.label === "Ann",
    myName: () => "Ann",
    onConversationsChanged: vi.fn(),
    onTripChanged: vi.fn(),
    onUnavailable: vi.fn(),
  };
}

beforeEach(() => {
  settingsStore.save({ name: "Ann", token: "" });
  tab = new MemoryStorage();
  device = new MemoryStorage();
  list = [conversation("c3", { lastMessageAt: "2026-12-09T12:00:00.000Z" }), conversation("c2", { subject: aboutBath }), conversation("c1", { lastMessageAt: "2026-12-08T10:00:00.000Z" })];
  threads = new Map([
    ["c1", [said(1, "First"), answered(2, "One.")]],
    ["c2", [said(1, "About Bath"), answered(2, "Two.")]],
    ["c3", [said(1, "Latest"), answered(2, "Three.")]],
  ]);
  answer = () => null;
  ({ sent } = fakeFetch((req) => {
    const own = answer(req);
    if (own) return own;
    const m = /^\/api\/conversations\/([^/?]+)\/messages(?:\?before=(\d+))?$/.exec(req.url);
    if (m) {
      const all = threads.get(m[1]!);
      if (!all) return json(404, { error: { code: "not_found", message: "No conversation." } });
      const before = m[2] ? Number(m[2]) : Infinity;
      const page = all.filter((x) => x.seq < before).slice(-2);
      const meta = list.find((c) => c.id === m[1]) ?? conversation(m[1]!);
      return json(200, { conversation: meta, messages: page, hasMore: page.length > 0 && page[0]!.seq > all[0]!.seq });
    }
    return json(404, { error: { code: "not_found", message: "Not here." } });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true));
const texts = (s: ChatSession) => s.state.items.map((i) => ("text" in i ? i.text : i.summary));

describe("which conversation opens", () => {
  it("the trip's latest at first; then the one this device had open, also after a reload", async () => {
    const s = new ChatSession("t1", deps());
    await s.open(null);
    expect(s.state.conversationId).toBe("c3");
    expect(texts(s)).toEqual(["Latest", "Three."]);

    await s.select(list[2]!);
    expect(texts(s)).toEqual(["First", "One."]);
    expect(device.getItem(rememberedKey("t1"))).toBe("c1");

    // A reload: a new session on the same device.
    const again = new ChatSession("t1", deps());
    await again.open(null);
    expect(again.state.conversationId).toBe("c1");
  });

  it("on a place's page, the newest about it, unless the person picked another during this visit", async () => {
    device.setItem(rememberedKey("t1"), "c1");
    const s = new ChatSession("t1", deps());
    await s.open({ type: "place", id: "p-bath" });
    expect(s.state.conversationId).toBe("c2");

    await s.select(list[0]!);
    await s.open({ type: "place", id: "p-bath" });
    expect(s.state.conversationId).toBe("c3");
  });

  it("a removed remembered one falls back to the latest; no conversations at all is a new one", async () => {
    device.setItem(rememberedKey("t1"), "gone");
    const s = new ChatSession("t1", deps());
    await s.open(null);
    expect(s.state.conversationId).toBe("c3");
    list = [];
    const empty = new ChatSession("t2", deps());
    await empty.open(null);
    expect(empty.state).toMatchObject({ conversationId: null, items: [] });
  });

  it("asked from a place's page, opens the newest about it, or starts one about it", async () => {
    const s = new ChatSession("t1", deps());
    await s.openAbout({ type: "place", id: "p-bath", name: "Bath" });
    expect(s.state.conversationId).toBe("c2");
    await s.openAbout({ type: "place", id: "p-york", name: "York" });
    expect(s.state).toMatchObject({ conversationId: null, items: [], newSubject: { type: "place", id: "p-york", name: "York" } });
    // The person chose it: opening again on another page keeps it.
    await s.open(null);
    expect(s.state.newSubject).toMatchObject({ id: "p-york" });
  });
});

describe("starting a conversation about a place", () => {
  it("creates it with its subject and title first, then talks in it", async () => {
    answer = (req) => {
      if (req.method === "POST" && req.url === "/api/trips/t1/conversations") return json(201, conversation("new", { subject: aboutBath, title: "Places to eat in Bath" }));
      if (req.url === "/api/trips/t1/chat") return sseResponse([sse("conversation", { conversationId: "new", created: false }), sse("text", { delta: "Found two." }), sse("done", { reason: "end" })]);
      return null;
    };
    const d = deps();
    const s = new ChatSession("t1", d);
    s.newConversation({ type: "place", id: "p-bath", name: "Bath" });
    expect(s.send("Where to eat?", { title: "Places to eat in Bath" })).toBe(true);
    await until(() => !s.state.running);
    const create = sent.find((r) => r.method === "POST" && r.url === "/api/trips/t1/conversations")!;
    expect(create.body).toEqual({ subjectType: "place", subjectId: "p-bath", title: "Places to eat in Bath" });
    const chat = sent.find((r) => r.url === "/api/trips/t1/chat")!;
    expect(chat.body).toMatchObject({ conversationId: "new", message: "Where to eat?" });
    expect(sent.indexOf(create)).toBeLessThan(sent.indexOf(chat));
    expect(s.state).toMatchObject({ conversationId: "new", newSubject: null, meta: { title: "Places to eat in Bath" } });
    expect(texts(s)).toEqual(["Where to eat?", "Found two."]);
    expect(s.state.items[0]).toMatchObject({ mine: true, author: "Ann" });
    expect(device.getItem(rememberedKey("t1"))).toBe("new");
    expect(d.onConversationsChanged).toHaveBeenCalled();
  });

  it("a trip-wide new conversation goes straight to the chat, which starts it", async () => {
    answer = (req) =>
      req.url === "/api/trips/t1/chat" ? sseResponse([sse("conversation", { conversationId: "fresh", created: true }), sse("done", { reason: "end" })]) : null;
    const s = new ChatSession("t1", deps());
    s.newConversation();
    s.send("Hello");
    await until(() => !s.state.running);
    expect(sent.some((r) => r.url === "/api/trips/t1/conversations" && r.method === "POST")).toBe(false);
    expect(sent.find((r) => r.url === "/api/trips/t1/chat")!.body).toEqual({ message: "Hello" });
    expect(s.state.conversationId).toBe("fresh");
  });

  it("when creating it fails, the message goes back to the box with the reason", async () => {
    answer = (req) => (req.url === "/api/trips/t1/conversations" ? json(400, { error: { code: "invalid_input", message: "That place is not in this trip." } }) : null);
    const s = new ChatSession("t1", deps());
    s.newConversation({ type: "place", id: "p-x", name: "X" });
    s.send("Hi");
    await until(() => !s.state.running);
    expect(s.state.draft).toBe("Hi");
    expect(texts(s)).toEqual(["That place is not in this trip."]);
    expect(sent.some((r) => r.url === "/api/trips/t1/chat")).toBe(false);
  });
});

describe("rename, delete and compact", () => {
  async function opened() {
    const d = deps();
    const s = new ChatSession("t1", d);
    await s.open(null);
    return { s, d };
  }

  it("renames with PATCH; a refusal comes back as a sentence", async () => {
    answer = (req) =>
      req.method === "PATCH" ? ((req.body as { title: string }).title === "x".repeat(130) ? json(400, { error: { code: "invalid_input", message: "Too long." } }) : json(200, conversation("c3", { title: "Our plan" }))) : null;
    const { s, d } = await opened();
    expect(await s.rename("Our plan")).toBeNull();
    expect(sent.at(-1)).toMatchObject({ method: "PATCH", url: "/api/conversations/c3", body: { title: "Our plan" } });
    expect(s.state.meta?.title).toBe("Our plan");
    expect(d.onConversationsChanged).toHaveBeenCalled();
    expect(await s.rename("x".repeat(130))).toBe("Too long.");
  });

  it("deletes with DELETE and says so; 409 while answering is a plain sentence", async () => {
    let busy = true;
    answer = (req) => (req.method === "DELETE" ? (busy ? json(409, { error: { code: "conflict", message: "busy" } }) : new Response(null, { status: 204 })) : null);
    const { s } = await opened();
    expect(await s.remove()).toBe(CONVERSATION_SENTENCES.deleteBusy);
    expect(s.state.conversationId).toBe("c3");
    busy = false;
    expect(await s.remove()).toBeNull();
    expect(sent.at(-1)).toMatchObject({ method: "DELETE", url: "/api/conversations/c3" });
    expect(s.state).toMatchObject({ conversationId: null, items: [], removed: { title: "Title c3", by: null } });
    expect(device.getItem(rememberedKey("t1"))).toBeNull();
  });

  it("compacts: the summary's marker shows and one line says what happened; 409, 503 and nothing new are plain sentences", async () => {
    const replies = [
      () => json(409, { error: { code: "conflict", message: "busy" } }),
      () => json(503, { error: { code: "unavailable", message: "no provider" } }),
      () => json(200, { compacted: false, summary: null }),
      () => {
        threads.set("c3", [...threads.get("c3")!, { ...said(3, "Summary of it."), role: "summary", doneReason: "manual" }]);
        return json(200, { compacted: true, summary: {} });
      },
    ];
    answer = (req) => (req.url === "/api/conversations/c3/compact" ? replies.shift()!() : null);
    const { s } = await opened();
    await s.compact();
    expect(texts(s).at(-1)).toBe(CONVERSATION_SENTENCES.compactBusy);
    await s.compact();
    expect(texts(s).at(-1)).toBe(CONVERSATION_SENTENCES.compactUnavailable);
    await s.compact();
    expect(texts(s).at(-1)).toBe(CONVERSATION_SENTENCES.nothingToCompact);
    await s.compact();
    // Read again (the newest page of two here): the marker, then the line.
    expect(texts(s)).toEqual(["Three.", NOTICES.summary, CONVERSATION_SENTENCES.compacted]);
    expect(s.state.compacting).toBe(false);
  });
});

describe("older messages", () => {
  it("are read on request with `before`, and go above", async () => {
    threads.set("c3", [said(1, "a"), answered(2, "b"), said(3, "c"), answered(4, "d"), said(5, "e"), answered(6, "f")]);
    const s = new ChatSession("t1", deps());
    await s.open(null);
    expect(texts(s)).toEqual(["e", "f"]);
    expect(s.state.hasMore).toBe(true);
    await s.loadOlder();
    expect(sent.at(-1)!.url).toBe("/api/conversations/c3/messages?before=5");
    expect(texts(s)).toEqual(["c", "d", "e", "f"]);
    await s.loadOlder();
    expect(texts(s)).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(s.state.hasMore).toBe(false);
  });
});

describe("someone else in the same conversation", () => {
  it("their question: busy shows who and blocks sending; idle reads the thread again", async () => {
    const s = new ChatSession("t1", deps());
    await s.open(null);
    s.onConversationEvent({ conversationId: "c3", kind: "busy", by: { kind: "person", label: "Ben" } });
    expect(s.state.busyBy).toBe("Ben");
    expect(s.send("Me too")).toBe(false);
    threads.set("c3", [...threads.get("c3")!, said(3, "Ben's question", "Ben"), answered(4, "Ben's answer")]);
    s.onConversationEvent({ conversationId: "c3", kind: "idle", by: { kind: "person", label: "Ben" } });
    expect(s.state.busyBy).toBeNull();
    await until(() => texts(s).includes("Ben's answer"));
    expect(s.state.items.find((i) => i.kind === "user" && i.text === "Ben's question")).toMatchObject({ author: "Ben" });
    expect(s.state.items.find((i) => i.kind === "user" && i.text === "Ben's question")).not.toHaveProperty("mine");
  });

  it("a thread read while someone's answer runs is busy, named after who asked", async () => {
    list[0] = conversation("c3", { busy: true, lastMessageAt: "2026-12-09T12:00:00.000Z" });
    threads.set("c3", [said(1, "Ben asks", "Ben"), { ...answered(2, "Half"), status: "running" }]);
    const s = new ChatSession("t1", deps());
    await s.open(null);
    expect(s.state.busyBy).toBe("Ben");
  });

  it("a new message refreshes the thread; another conversation's events leave it alone", async () => {
    const s = new ChatSession("t1", deps());
    await s.open(null);
    const reads = () => sent.filter((r) => r.url.startsWith("/api/conversations/c3/messages")).length;
    const before = reads();
    s.onConversationEvent({ conversationId: "c1", kind: "message" });
    expect(reads()).toBe(before);
    s.onConversationEvent({ conversationId: "c3", kind: "message" });
    await until(() => reads() === before + 1);
  });

  it("deleted while open: an empty thread, and who did it", async () => {
    const s = new ChatSession("t1", deps());
    await s.open(null);
    s.onConversationEvent({ conversationId: "c3", kind: "deleted", by: { kind: "person", label: "Ben" } });
    expect(s.state).toMatchObject({ conversationId: null, items: [], removed: { title: "Title c3", by: "Ben" } });
    s.dismissRemoved();
    expect(s.state.removed).toBeNull();
  });

  it("a 409 on send (someone else just asked) says so and keeps the message", async () => {
    answer = (req) => (req.url === "/api/trips/t1/chat" ? json(409, { error: { code: "conflict", message: "busy", details: { reason: "busy" } } }) : null);
    const s = new ChatSession("t1", deps());
    await s.open(null);
    s.send("Hello");
    await until(() => !s.state.running);
    expect(texts(s).at(-1)).toBe(CONVERSATION_SENTENCES.busy);
    expect(s.state.draft).toBe("Hello");
  });
});

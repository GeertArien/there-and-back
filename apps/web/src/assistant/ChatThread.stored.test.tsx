// @vitest-environment happy-dom
// A stored, shared thread on screen (decisions 58 and 59): who wrote what,
// how unfinished answers read, the summary's marker, Undo state from the
// server, someone else's question in progress, and a place's starters.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ConversationView, MessagesPage, MessageView } from "@/lib/api";
import { ChatSession, type ChatDeps } from "./chat-session";
import { NOTICES } from "./chat-state";
import { ChatThread } from "./ChatThread";
import { ConversationList } from "./ConversationList";
import { placeStarters } from "./conversations";
import type { ChatRequest } from "./stream";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = "2026-12-09T10:00:00.000Z";
const msg = (m: Partial<MessageView> & Pick<MessageView, "seq" | "role">): MessageView => ({
  id: `m${m.seq}`,
  status: "done",
  author: { kind: "person", label: "Ann" },
  text: "",
  flow: null,
  context: null,
  parts: [],
  doneReason: null,
  error: null,
  createdAt: AT,
  ...m,
});
const meta = (extra: Partial<ConversationView> = {}): ConversationView => ({
  id: "c1",
  tripId: "t1",
  title: "Plans",
  subject: { type: "trip", id: null, name: "UK", exists: true },
  createdBy: { kind: "person", label: "Ann" },
  createdAt: AT,
  lastMessageAt: AT,
  messageCount: 4,
  busy: false,
  ...extra,
});

let container: HTMLDivElement;
let root: Root;
let requests: ChatRequest[];
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  requests = [];
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function session(page: MessagesPage | null): Promise<ChatSession> {
  const deps: ChatDeps = {
    // Never answers: enough to see what was asked.
    stream: (_tripId, request) => {
      requests.push(request);
      return new Promise(() => {});
    },
    undo: vi.fn(async () => {}),
    storage: null,
    ...(page ? { load: async () => page, list: async () => [page.conversation] } : {}),
    isMe: (a) => a.label === "Ann",
    onTripChanged: vi.fn(),
    onUnavailable: vi.fn(),
  };
  const s = new ChatSession("t1", deps);
  await act(() => s.open(null));
  return s;
}

const render = (node: React.ReactNode) => act(() => root.render(node));
const nameOf = (b: HTMLButtonElement) => b.getAttribute("aria-label") ?? b.textContent!.trim();
const buttons = () => [...container.querySelectorAll("button")].map(nameOf);
const button = (name: string) => [...container.querySelectorAll("button")].find((b) => nameOf(b) === name)!;
const log = () => container.querySelector('[role="log"]')!;
const items = () => [...log().querySelectorAll(":scope > li")].map((li) => li.textContent!.replace(/\s+/g, " ").trim());

const THREAD: MessagesPage = {
  conversation: meta(),
  hasMore: false,
  messages: [
    msg({ seq: 1, role: "user", text: "Add Bath" }),
    msg({
      seq: 2,
      role: "assistant",
      author: { kind: "ai", label: "Assistant" },
      parts: [
        { type: "change", changeId: "ch1", summary: "Added Bath", undone: true },
        { type: "change", changeId: "ch2", summary: "Starred Bath", undone: false },
        { type: "text", text: "Done." },
      ],
      doneReason: "end",
    }),
    msg({ seq: 3, role: "summary", text: "Summary." }),
    msg({ seq: 4, role: "user", text: "And York?", author: { kind: "person", label: "Ben" } }),
    msg({ seq: 5, role: "assistant", status: "interrupted", author: { kind: "ai", label: "Assistant" } }),
    msg({ seq: 6, role: "user", text: "Try York again" }),
    msg({ seq: 7, role: "assistant", status: "failed", error: "The AI provider failed.", author: { kind: "ai", label: "Assistant" } }),
  ],
};

describe("a stored thread", () => {
  it("renders every kind of message: authors of others, the summary marker, Undo state, unfinished answers with Ask again at the end", async () => {
    const s = await session(THREAD);
    render(<ChatThread session={s} flows={[]} />);
    expect(items()).toEqual([
      expect.stringMatching(/^Add Bath/),
      "Added BathUndone",
      "Starred BathUndo",
      "Done.",
      NOTICES.summary,
      expect.stringMatching(/^BenAnd York\?/),
      NOTICES.unfinished,
      expect.stringMatching(/^Try York again/),
      "The AI provider failed.Ask again",
    ]);
    // My own message has no name while I am alone on the trip; Ben's has his.
    expect(items()[0]).toMatch(/^Add Bath/);
    // Undo from the server's state: the undone one says so, the other can be undone.
    expect(buttons()).toContain("Undo: Starred Bath");
    expect(buttons()).not.toContain("Undo: Added Bath");
    expect(log().querySelector('[role="separator"]')!.getAttribute("aria-label")).toBe(NOTICES.summary);
    // Only the last unfinished answer offers to ask again, and it sends the same words.
    expect(buttons().filter((b) => b === "Ask again")).toHaveLength(1);
    act(() => button("Ask again").click());
    expect(requests).toEqual([{ message: "Try York again", conversationId: "c1" }]);
  });

  it("names every message's author once the trip has more than one member", async () => {
    const s = await session(THREAD);
    render(<ChatThread session={s} flows={[]} showAuthors />);
    expect(items()[0]).toMatch(/^AnnAdd Bath/);
  });

  it("shows the time of a message on request", async () => {
    const s = await session(THREAD);
    render(<ChatThread session={s} flows={[]} />);
    const bubble = log().querySelector("li p.rounded-xl") as HTMLElement;
    expect(log().querySelector("time")).toBeNull();
    act(() => bubble.click());
    expect(log().querySelector("time")!.getAttribute("datetime")).toBe(AT);
  });

  it("offers older messages when there are more", async () => {
    const s = await session({ ...THREAD, hasMore: true });
    render(<ChatThread session={s} flows={[]} />);
    expect(buttons()[0]).toBe("Show earlier messages");
  });

  it("while someone else's question is answered: says who, and Send waits with a plain reason", async () => {
    const s = await session(THREAD);
    render(<ChatThread session={s} flows={[]} pageLine="Looking at: Bath" />);
    expect(container.textContent).toContain("Looking at: Bath");
    act(() => s.onConversationEvent({ conversationId: "c1", kind: "busy", by: { kind: "person", label: "Ben" } }));
    expect(container.textContent).toContain("Ben is asking…");
    expect(container.textContent).toContain("Ben is asking the assistant; you can send once it has finished.");
    expect(button("Send").disabled).toBe(true);
    expect(buttons()).not.toContain("Ask again");
    expect(log().getAttribute("aria-busy")).toBe("true");
  });
});

describe("a new conversation about a place", () => {
  it("offers three prepared questions instead of the flows, each sent as an ordinary message", async () => {
    const s = await session(null);
    s.newConversation({ type: "place", id: "p-bath", name: "Bath" });
    render(<ChatThread session={s} flows={[{ name: "brief_interview", title: "Brief interview", description: "" }]} starters={placeStarters("Bath")} />);
    expect(buttons().slice(0, 3)).toEqual(["Places to eat", "Things to see and do", "Public transport"]);
    expect(buttons()).not.toContain("Brief interview");
    act(() => button("Places to eat").click());
    expect(requests).toEqual([{ message: placeStarters("Bath")[0]!.message }]);
  });
});

describe("the list of conversations", () => {
  it("shows this page's first, then the others, with who started them, when, and which are answering", () => {
    const onNew = vi.fn();
    const onSelect = vi.fn();
    const list = [
      meta({ id: "a", title: "Route ideas", lastMessageAt: "2026-12-09T12:00:00.000Z", createdBy: { kind: "person", label: "Ben" }, busy: true }),
      meta({ id: "b", title: "Eat in Bath", subject: { type: "place", id: "p-bath", name: "Bath", exists: true } }),
      meta({ id: "c", title: "The north", subject: { type: "itinerary", id: "i1", name: "Scotland & the North", exists: true }, lastMessageAt: "2026-12-08T10:00:00.000Z" }),
    ];
    render(
      <ConversationList
        conversations={list}
        loading={false}
        failed={false}
        currentId="b"
        subject={{ type: "place", id: "p-bath", name: "Bath" }}
        removed={{ title: "Old", by: "Ben" }}
        running={false}
        onSelect={onSelect}
        onNew={onNew}
      />,
    );
    expect([...container.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["About Bath", "Other conversations"]);
    const rows = [...container.querySelectorAll("li button")].map((b) => b.textContent);
    expect(rows).toEqual([expect.stringMatching(/^Eat in Bathby Ann · /), "Route ideasby Ben · answering…", expect.stringMatching(/^The northScotland & the North · by Ann · /)]);
    expect(container.querySelector('[aria-current="true"]')!.textContent).toContain("Eat in Bath");
    expect(container.textContent).toContain("Ben deleted “Old”.");
    act(() => button("New conversation about Bath").click());
    expect(onNew).toHaveBeenCalledWith({ type: "place", id: "p-bath", name: "Bath" });
    act(() => button("New conversation").click());
    expect(onNew).toHaveBeenLastCalledWith(null);
    act(() => (container.querySelectorAll("li button")[1] as HTMLButtonElement).click());
    expect(onSelect).toHaveBeenCalledWith(list[0]);
  });

  it("offers a new conversation about the itinerary on its page, and waits while an answer comes", () => {
    render(
      <ConversationList conversations={[]} loading={false} failed={false} currentId={null} subject={{ type: "itinerary", id: "i1", name: "North" }} removed={null} running onSelect={vi.fn()} onNew={vi.fn()} />,
    );
    expect(button("New conversation about this itinerary").disabled).toBe(true);
    expect(container.textContent).toContain("No conversations yet.");
    expect(container.textContent).toContain("You can switch once the answer is finished.");
  });
});

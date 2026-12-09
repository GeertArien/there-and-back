import { describe, expect, it } from "vitest";
import { NOTICES, activity, chatReducer, fromSaved, initialChat, itemsFromMessages, toSaved, type ChatAction, type ChatState } from "./chat-state";
import type { MessageView } from "@/lib/api";
import type { ChatEvent } from "./stream";

const run = (state: ChatState, ...actions: ChatAction[]) => actions.reduce(chatReducer, state);
const ev = (event: ChatEvent): ChatAction => ({ type: "event", event });
const shape = (state: ChatState) =>
  state.items.map((i) => {
    switch (i.kind) {
      case "user":
        return `user${i.flow ? " (flow)" : ""}: ${i.text}`;
      case "assistant":
        return `assistant: ${i.text}`;
      case "change":
        return `change ${i.changeId} [${i.undo.status}]: ${i.summary}`;
      case "notice":
        return `${i.tone}: ${i.text}`;
    }
  });

describe("the chat reducer", () => {
  it("turns a run into a transcript: the message, streamed text, tool activity, changes, then done", () => {
    let s = run(initialChat, { type: "send", text: "Plan it" });
    expect(s.running).toBe(true);
    expect(activity(s)).toBe("Thinking…");

    s = run(s, ev({ type: "conversation", conversationId: "c1" }), ev({ type: "text", delta: "I'll " }), ev({ type: "text", delta: "look." }));
    expect(s.conversationId).toBe("c1");
    expect(activity(s)).toBeNull(); // the text itself shows something is happening

    s = run(s, ev({ type: "tool-call", id: "a", name: "get_trip" }));
    expect(activity(s)).toBe("Looking at the trip…");
    s = run(s, ev({ type: "tool-call", id: "b", name: "web_search" }));
    expect(activity(s)).toBe("Searching the web…");
    // A failed tool call is not shown; the model corrects itself.
    s = run(s, ev({ type: "tool-result", id: "b", name: "web_search", ok: false }));
    expect(activity(s)).toBe("Looking at the trip…");
    s = run(s, ev({ type: "tool-result", id: "a", name: "get_trip", ok: true }));
    expect(activity(s)).toBe("Thinking…");

    s = run(
      s,
      ev({ type: "tool-call", id: "c", name: "create_itinerary" }),
      ev({ type: "change", changeId: "ch1", summary: "Created Southern Coasts" }),
      ev({ type: "tool-result", id: "c", name: "create_itinerary", ok: true }),
      ev({ type: "text", delta: "Done." }),
      ev({ type: "done", reason: "end" }),
    );
    expect(shape(s)).toEqual([
      "user: Plan it",
      "assistant: I'll look.",
      "change ch1 [idle]: Created Southern Coasts",
      "assistant: Done.",
    ]);
    expect(s.running).toBe(false);
    expect(activity(s)).toBeNull();
  });

  it("shows a flow as its title", () => {
    const s = run(initialChat, { type: "send", text: "Brief interview", flow: true });
    expect(shape(s)).toEqual(["user (flow): Brief interview"]);
  });

  it("says why a run ended early, in one sentence per reason", () => {
    const start = run(initialChat, { type: "send", text: "go" });
    for (const reason of ["step-limit", "max_tokens", "refusal", "other"] as const) {
      const s = run(start, ev({ type: "done", reason }));
      expect(shape(s).at(-1)).toBe(`problem: ${NOTICES.done[reason]}`);
      expect(s.running).toBe(false);
    }
    expect(shape(run(start, ev({ type: "done", reason: "step-limit" }))).at(-1)).toMatch(/continue/);
    expect(shape(run(start, ev({ type: "done", reason: "aborted" }))).at(-1)).toBe("quiet: Stopped.");
  });

  it("keeps what streamed before an error event, and shows its sentence", () => {
    const s = run(initialChat, { type: "send", text: "go" }, ev({ type: "text", delta: "Partly" }), ev({ type: "error", message: "The AI provider failed." }));
    expect(shape(s)).toEqual(["user: go", "assistant: Partly", "problem: The AI provider failed."]);
    expect(s.running).toBe(false);
  });

  it("a refusal before the stream takes the message back out and says why", () => {
    const s = run(initialChat, { type: "send", text: "go" }, { type: "rejected", message: "Still answering." });
    expect(shape(s)).toEqual(["problem: Still answering."]);
    expect(s.running).toBe(false);
  });

  it("a stop and a dropped connection each leave one line, and the changes made stay", () => {
    const mid = run(initialChat, { type: "send", text: "go" }, ev({ type: "change", changeId: "ch1", summary: "Added Bath" }), ev({ type: "tool-call", id: "a", name: "add_stop" }));
    expect(shape(run(mid, { type: "stopped" })).slice(1)).toEqual(["change ch1 [idle]: Added Bath", "quiet: Stopped."]);
    const dropped = run(mid, { type: "dropped" });
    expect(shape(dropped).at(-1)).toBe(`problem: ${NOTICES.dropped}`);
    expect(dropped.tools).toEqual([]);
    // Stop after the run already ended adds nothing.
    expect(run(dropped, { type: "stopped" })).toBe(dropped);
  });

  it("notices when the server forgot the conversation, and carries on in the new one", () => {
    let s = run(initialChat, { type: "send", text: "one" }, ev({ type: "conversation", conversationId: "c1" }), ev({ type: "done", reason: "end" }));
    s = run(s, { type: "send", text: "two" }, ev({ type: "conversation", conversationId: "c1" }));
    expect(shape(s)).toEqual(["user: one", "user: two"]);
    s = run(s, ev({ type: "done", reason: "end" }), { type: "send", text: "three" }, ev({ type: "conversation", conversationId: "c2" }));
    expect(s.conversationId).toBe("c2");
    expect(shape(s)).toEqual(["user: one", "user: two", `quiet: ${NOTICES.forgotten}`, "user: three"]);
  });

  it("tracks each change's undo", () => {
    let s = run(initialChat, { type: "send", text: "go" }, ev({ type: "change", changeId: "ch1", summary: "A" }), ev({ type: "change", changeId: "ch2", summary: "B" }));
    const [a, b] = s.items.filter((i) => i.kind === "change");
    s = run(s, { type: "undo", itemId: a!.id, undo: { status: "pending" } }, { type: "undo", itemId: b!.id, undo: { status: "refused", message: "A later change touched it." } });
    expect(shape(s).slice(1)).toEqual(["change ch1 [pending]: A", "change ch2 [refused]: B"]);
    s = run(s, { type: "undo", itemId: a!.id, undo: { status: "undone" } });
    expect(shape(s)[1]).toBe("change ch1 [undone]: A");
  });

  it("a reset clears the thread but never reuses item ids", () => {
    const s = run(initialChat, { type: "send", text: "go" }, ev({ type: "conversation", conversationId: "c1" }), { type: "reset" });
    expect(s).toMatchObject({ conversationId: null, items: [], running: false });
    expect(run(s, { type: "send", text: "again" }).items[0]!.id).toBeGreaterThan(1);
  });
});

describe("saving the thread", () => {
  it("round-trips the conversation id and the transcript", () => {
    const s = run(initialChat, { type: "send", text: "go" }, ev({ type: "conversation", conversationId: "c1" }), ev({ type: "text", delta: "Hi" }), ev({ type: "change", changeId: "ch1", summary: "A" }), ev({ type: "done", reason: "end" }));
    const back = fromSaved(JSON.stringify(toSaved(s)));
    expect(back.conversationId).toBe("c1");
    expect(shape(back)).toEqual(shape(s));
    expect(back.nextId).toBe(s.nextId);
  });

  it("a run cut by a reload says so; a pending undo is offered again", () => {
    let s = run(initialChat, { type: "send", text: "go" }, ev({ type: "change", changeId: "ch1", summary: "A" }));
    s = run(s, { type: "undo", itemId: s.items[1]!.id, undo: { status: "pending" } });
    const back = fromSaved(JSON.stringify(toSaved(s)));
    expect(back.running).toBe(false);
    expect(shape(back)).toEqual(["user: go", "change ch1 [idle]: A", `quiet: ${NOTICES.reloaded}`]);
  });

  it("starts empty from nothing, junk or another version, and drops malformed items", () => {
    expect(fromSaved(null)).toEqual(initialChat);
    expect(fromSaved("{not json")).toEqual(initialChat);
    expect(fromSaved('{"v":2,"items":[]}')).toEqual(initialChat);
    const back = fromSaved(JSON.stringify({ v: 1, conversationId: 5, items: [{ id: 1, kind: "user", text: "ok" }, { id: 2, kind: "html", text: "<b>" }, null], running: false }));
    expect(back.conversationId).toBeNull();
    expect(shape(back)).toEqual(["user: ok"]);
  });
});

describe("a stored thread shown again (decision 58)", () => {
  const base = { author: { kind: "person" as const, label: "Ann" }, flow: null, context: null, parts: [], doneReason: null, error: null, createdAt: "2026-12-09T10:00:00Z" };
  const message = (m: Partial<MessageView> & Pick<MessageView, "seq" | "role">): MessageView => ({ id: `m${m.seq}`, status: "done", text: "", ...base, ...m });

  it("shows the words with who and when, the answers, their changes with Undo state, how unfinished answers ended, and where a summary took over", () => {
    const items = itemsFromMessages([
      message({ seq: 1, role: "user", text: "Add Bath" }),
      message({
        seq: 2,
        role: "assistant",
        doneReason: "end",
        parts: [
          { type: "text", text: "Adding. " },
          { type: "tool", id: "t1", name: "create_place", ok: true },
          { type: "change", changeId: "c1", summary: "Added Bath", undone: false },
          { type: "text", text: "Done." },
        ],
      }),
      message({ seq: 3, role: "summary", text: "Summary of it all" }),
      message({ seq: 4, role: "user", text: "Undo-able?" }),
      message({ seq: 5, role: "assistant", status: "interrupted", parts: [{ type: "change", changeId: "c2", summary: "Removed York", undone: true }] }),
      message({ seq: 6, role: "user", text: "Again" }),
      message({ seq: 7, role: "assistant", status: "failed", error: "The provider failed." }),
    ]);
    const at = "2026-12-09T10:00:00Z";
    expect(items).toEqual([
      { kind: "user", text: "Add Bath", author: "Ann", at },
      { kind: "assistant", text: "Adding. ", at },
      { kind: "change", changeId: "c1", summary: "Added Bath", undo: { status: "idle" } },
      { kind: "assistant", text: "Done." },
      // The assistant reads the summary instead of what is above; the thread still shows it all.
      { kind: "summary", text: NOTICES.summary },
      { kind: "user", text: "Undo-able?", author: "Ann", at },
      { kind: "change", changeId: "c2", summary: "Removed York", undo: { status: "undone" } },
      // Cut off by a restart (not Stop): said so, with the question to ask again.
      { kind: "notice", tone: "quiet", text: NOTICES.unfinished, retry: "Undo-able?" },
      { kind: "user", text: "Again", author: "Ann", at },
      { kind: "notice", tone: "problem", text: "The provider failed.", retry: "Again" },
    ]);
  });

  it("marks this person's own messages, and never offers to send a flow's title again", () => {
    const items = itemsFromMessages(
      [
        message({ seq: 1, role: "user", text: "Brief interview", flow: { name: "brief_interview", title: "Brief interview" } }),
        message({ seq: 2, role: "assistant", status: "interrupted", doneReason: "aborted" }),
        message({ seq: 3, role: "user", text: "Hi", author: { kind: "person", label: "Ben" } }),
      ],
      (author) => author.label === "Ann",
    );
    expect(items).toEqual([
      { kind: "user", text: "Brief interview", flow: true, author: "Ann", mine: true, at: "2026-12-09T10:00:00Z" },
      { kind: "notice", tone: "quiet", text: NOTICES.stopped },
      { kind: "user", text: "Hi", author: "Ben", at: "2026-12-09T10:00:00Z" },
    ]);
  });
});


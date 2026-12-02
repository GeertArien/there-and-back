import { afterEach, describe, expect, it } from "vitest";
import type { AgentMessage } from "@there-and-back/core";
import { ConversationStore, TurnRecorder } from "./conversations.js";

const stores: ConversationStore[] = [];
const store = (options: ConstructorParameters<typeof ConversationStore>[0] = {}) => {
  const s = new ConversationStore(options);
  stores.push(s);
  return s;
};
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

describe("ConversationStore", () => {
  it("binds a conversation to its trip", () => {
    const s = store();
    const c = s.create("trip-1");
    expect(s.find(c.id, "trip-1")).toBe(c);
    expect(s.find(c.id, "trip-2")).toBeUndefined();
    expect(s.find(undefined, "trip-1")).toBeUndefined();
  });

  it("keeps at most `max`, pushing out the one idle the longest and sparing running ones", () => {
    const s = store({ max: 2 });
    const a = s.create("t");
    const b = s.create("t");
    a.lastUsed = 1;
    b.lastUsed = 2;
    a.run = new AbortController();
    s.create("t");
    expect(s.size).toBe(2);
    expect(s.get(a.id)).toBe(a);
    expect(s.get(b.id)).toBeUndefined();
  });

  it("sweeps idle conversations, but not running ones", () => {
    const s = store({ idleMs: 1000 });
    const idle = s.create("t");
    const running = s.create("t");
    const fresh = s.create("t");
    idle.lastUsed = running.lastUsed = 0;
    fresh.lastUsed = 4500;
    running.run = new AbortController();
    s.sweep(5000);
    expect(s.get(idle.id)).toBeUndefined();
    expect(s.get(running.id)).toBe(running);
    expect(s.get(fresh.id)).toBe(fresh);
  });

  it("stops the run of a deleted conversation", () => {
    const s = store();
    const c = s.create("t");
    const run = new AbortController();
    c.run = run;
    expect(s.delete(c.id)).toBe(true);
    expect(run.signal.aborted).toBe(true);
    expect(s.delete(c.id)).toBe(false);
  });
});

describe("TurnRecorder", () => {
  const user = (content: string): AgentMessage => ({ role: "user", content });
  const assistant = (text: string, ids: string[] = []): AgentMessage => ({
    role: "assistant",
    text,
    toolCalls: ids.map((id) => ({ id, name: "get_trip", args: {} })),
  });
  const tool = (id: string): AgentMessage => ({ role: "tool", toolCallId: id, name: "get_trip", content: "{}" });

  it("keeps a clean run whole", () => {
    const history: AgentMessage[] = [user("a"), assistant("b")];
    const turn = new TurnRecorder(history, { role: "user", content: "c" });
    turn.add(assistant("", ["1"]));
    turn.add(tool("1"));
    turn.add(assistant("done"));
    turn.finish();
    expect(history.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "tool", "assistant"]);
  });

  it("never leaves tool calls without their results", () => {
    const history: AgentMessage[] = [];
    const turn = new TurnRecorder(history, { role: "user", content: "c" });
    turn.add(assistant("", ["1", "2"]));
    turn.add(tool("1"));
    turn.add(tool("2"));
    turn.add(assistant("", ["3", "4"]));
    turn.add(tool("3"));
    turn.finish(); // aborted before tool 4
    expect(history.map((m) => m.role)).toEqual(["user", "assistant", "tool", "tool"]);
  });

  it("drops the question when nothing answered it", () => {
    const history: AgentMessage[] = [user("a"), assistant("b")];
    new TurnRecorder(history, { role: "user", content: "c" }).finish();
    expect(history).toHaveLength(2);
  });
});

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChatSession, type ChatDeps } from "./chat-session";
import type { ChatEvent, ChatRequest } from "./stream";
import { ChatThread } from "./ChatThread";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FLOWS = [
  { name: "brief_interview", title: "Brief interview", description: "Asks a few questions." },
  { name: "generate_options", title: "Generate options", description: "Creates itineraries." },
  { name: "mix_options", title: "Mix options", description: "Makes one new itinerary from parts of two." },
];

let container: HTMLDivElement;
let root: Root;
let push: (event: ChatEvent) => void;
let finish: () => void;
let requests: ChatRequest[];
let session: ChatSession;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  requests = [];
  // A stream the test drives event by event.
  const stream: ChatDeps["stream"] = (_tripId, request, onEvent) => {
    requests.push(request);
    push = (e) => act(() => onEvent(e));
    return new Promise((resolve) => {
      finish = () => act(() => resolve("finished"));
    });
  };
  session = new ChatSession("t1", {
    stream,
    undo: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
    storage: null,
    onTripChanged: vi.fn(),
    onUnavailable: vi.fn(),
  });
  act(() => root.render(<ChatThread session={session} flows={FLOWS} />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const button = (name: string) => {
  const found = [...container.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
const buttons = () => [...container.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
const box = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
function type(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the chat thread", () => {
  it("offers the three flows when empty, with their descriptions, and a labelled message box", () => {
    expect(buttons().slice(0, 3)).toEqual(["Brief interview", "Generate options", "Mix options"]);
    expect(container.textContent).toContain("Creates itineraries.");
    expect(container.textContent).toContain("Makes one new itinerary from parts of two.");
    const label = container.querySelector("label")!;
    expect(label.textContent).toBe("Message");
    expect(label.htmlFor).toBe(box().id);
    expect(button("Send").disabled).toBe(true);
  });

  it("starts a flow; while it runs Stop replaces Send; a change line has its own Undo", () => {
    act(() => button("Brief interview").click());
    expect(requests).toEqual([{ flow: "brief_interview" }]);
    expect(container.querySelector('[role="log"]')!.textContent).toContain("Brief interview");
    expect(buttons()).toContain("Stop");
    expect(buttons()).not.toContain("Send");

    push({ type: "tool-call", id: "1", name: "update_brief" });
    expect(container.textContent).toContain("Updating the brief…");
    push({ type: "change", changeId: "ch1", summary: "Updated the brief" });
    push({ type: "text", delta: "**Saved.** See <b>this</b> [Bath](https://visitbath.co.uk)" });
    push({ type: "done", reason: "end" });
    finish();

    expect(container.querySelector('[role="group"][aria-label="Change: Updated the brief"]')).toBeTruthy();
    expect(button("Undo: Updated the brief")).toBeTruthy();
    expect(container.querySelector("strong")!.textContent).toBe("Saved.");
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("a")!.getAttribute("rel")).toBe("noopener noreferrer");
    expect(buttons()).toContain("Send");
  });

  it("keeps the flows as quiet actions above the box in a conversation, hidden while a run goes", () => {
    const actions = () => container.querySelector('[role="group"][aria-label="Start a flow"]');
    // An empty thread has the large starters, and no second set.
    expect(actions()).toBeNull();
    expect(buttons().filter((b) => b === "Generate options")).toHaveLength(1);

    act(() => button("Brief interview").click());
    expect(actions()!.getAttribute("aria-hidden")).toBe("true");
    push({ type: "text", delta: "Saved. Shall I generate a few itinerary options?" });
    push({ type: "done", reason: "end" });
    finish();

    // The large starters are gone; the compact actions remain, one each.
    expect(actions()!.getAttribute("aria-hidden")).toBeNull();
    expect([...actions()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Brief interview", "Generate options", "Mix options"]);
    expect(buttons().filter((b) => b === "Generate options")).toHaveLength(1);
    // Above the message box, in the same form.
    expect(actions()!.closest("form")).toBe(box().closest("form"));

    act(() => button("Generate options").click());
    expect(requests).toEqual([{ flow: "brief_interview" }, { flow: "generate_options" }]);
    expect(actions()!.getAttribute("aria-hidden")).toBe("true");
  });

  it("starts Mix options without a request: the assistant asks what to mix", () => {
    act(() => button("Mix options").click());
    expect(requests).toEqual([{ flow: "mix_options" }]);
    expect(container.querySelector('[role="log"]')!.textContent).toContain("Mix options");
  });

  it("Enter sends from a keyboard, Shift+Enter does not", () => {
    type("Hello there");
    act(() => {
      box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    });
    expect(requests).toEqual([]);
    act(() => {
      box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(requests).toEqual([{ message: "Hello there" }]);
    expect(box().value).toBe("");
  });
});

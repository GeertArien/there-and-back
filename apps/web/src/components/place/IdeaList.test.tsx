// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { fakeFetch, json } from "@/lib/testing/fake-fetch";
import { place } from "@/lib/testing/fixtures";
import { settingsStore } from "@/lib/stores/settings";
import type { PlaceDetail } from "@/lib/types";
import { ideaChanges, ideaValues } from "./IdeaForm";
import { IdeaList } from "./IdeaList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Idea = PlaceDetail["ideas"][number];
const idea = (id: string, title: string, kind: Idea["kind"], position: number): Idea => ({ id, title, note: "", link: null, kind, bookAhead: false, position });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  settingsStore.save({ name: "Ann", token: "" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function mount(ideas: Idea[], readOnly = false) {
  act(() =>
    root.render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <IdeaList tripId="t1" place={{ id: "p-bath", name: "Bath", ideas }} readOnly={readOnly} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

/** Each idea row as "Heading › Title" when a kind's heading starts there, else the title. */
const rows = () =>
  [...container.querySelectorAll('[aria-label="Ideas for Bath"] > li')].map((li) => {
    const heading = li.querySelector("h4")?.textContent;
    return heading ? `${heading} › ${li.getAttribute("aria-label")}` : li.getAttribute("aria-label");
  });

describe("a place's ideas by kind", () => {
  it("groups them under Eat, See, Do, Getting around and Other, keeping their order inside a kind", () => {
    mount([
      idea("a", "Walk the walls", "do", 0),
      idea("b", "Sally Lunn's", "eat", 1),
      idea("c", "Bus pass", "transport", 2),
      idea("d", "Roman Baths", "see", 3),
      idea("e", "The Pump Room", "eat", 4),
      idea("f", "Something", "other", 5),
    ]);
    expect(rows()).toEqual(["Eat › Sally Lunn's", "The Pump Room", "See › Roman Baths", "Do › Walk the walls", "Getting around › Bus pass", "Other › Something"]);
  });

  it("shows no headings while every idea is Other (ideas from before kinds)", () => {
    mount([idea("a", "One", "other", 0), idea("b", "Two", "other", 1)]);
    expect(rows()).toEqual(["One", "Two"]);
    expect(container.querySelector("h4")).toBeNull();
  });

  it("groups them the same where they are only read (a stop's page)", () => {
    mount([idea("a", "Walk", "do", 0), idea("b", "Lunch", "eat", 1)], true);
    expect(rows()).toEqual(["Eat › Lunch", "Do › Walk"]);
    expect(container.textContent).not.toContain("Add an idea");
  });

  it("adds an idea with the kind picked in the form, Other by default", async () => {
    const { sent } = fakeFetch((req) =>
      req.url === "/api/ideas" ? json(200, { changeId: "ch1", ideaId: "d9", place: place() }) : json(200, { changes: [] }),
    );
    mount([]);
    const add = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Add an idea"))!;
    act(() => add.click());
    const form = container.querySelector('form[aria-label="New idea"]') as HTMLFormElement;
    const kind = form.querySelector("select")!;
    expect(container.querySelector(`label[for="${kind.id}"]`)!.textContent).toBe("Kind");
    expect(kind.value).toBe("other");
    expect([...kind.options].map((o) => o.textContent)).toEqual(["Eat", "See", "Do", "Getting around", "Other"]);
    const title = form.querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "Sally Lunn's");
      title.dispatchEvent(new Event("input", { bubbles: true }));
      kind.value = "eat";
      kind.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => form.requestSubmit());
    expect(sent.find((r) => r.url === "/api/ideas")!.body).toEqual({ placeId: "p-bath", title: "Sally Lunn's", kind: "eat" });
  });
});

describe("the idea form's changes", () => {
  it("leaves the kind out of a new idea when it is Other, and sends a changed kind on edit", () => {
    expect(ideaChanges({ ...ideaValues(), title: "Thing" })).toEqual({ title: "Thing" });
    expect(ideaChanges({ ...ideaValues(), title: "Bus", kind: "transport" })).toEqual({ title: "Bus", kind: "transport" });
    const old = idea("a", "Lunch", "other", 0);
    expect(ideaValues(old).kind).toBe("other");
    expect(ideaChanges({ ...ideaValues(old), kind: "eat" }, old)).toEqual({ kind: "eat" });
    expect(ideaChanges(ideaValues(old), old)).toEqual({});
  });
});

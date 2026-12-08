// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@/lib/query-client";
import { place } from "@/lib/testing/fixtures";
import type { PlaceDetail as Place } from "@/lib/types";
import { PlaceDetail } from "./PlaceDetail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function mount(p: Place) {
  act(() =>
    root.render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[`/trips/t1/route/places/${p.id}`]}>
          <PlaceDetail tripId="t1" place={p} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

const text = () => container.textContent!.replace(/\s+/g, " ");
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

describe("a place's page", () => {
  it("shows the name, the stars as a control with their meaning, and the shared description, saying it is shared", () => {
    mount(place({ stars: 2, starred: true }));
    expect(container.querySelector("h2")!.textContent).toBe("Bath");
    const stars = container.querySelector('[role="radiogroup"][aria-label="Stars for Bath"]')!;
    expect(stars.querySelector('[aria-checked="true"]')!.getAttribute("aria-label")).toBe("2 stars: want to");
    expect(text()).toContain("Want to");
    expect(text()).toContain("England · United Kingdom");
    expect(text()).toContain("In 2 itineraries");
    expect(text()).toContain("Roman baths and Georgian crescents.");
    expect(text()).toContain("Shared by every itinerary that goes to Bath.");
    expect(button("Edit name and description")).toBeDefined();
    expect(container.querySelector('[aria-label="Map of Bath."]')).not.toBeNull();
  });

  it("lists where it is used, each leading to the itinerary and to the stop with its nights", () => {
    mount(place());
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(
      expect.arrayContaining([
        "/trips/t1/route/itineraries/i1",
        "/trips/t1/route/stops/s2",
        "/trips/t1/route/itineraries/i2",
        "/trips/t1/route/stops/s9",
      ]),
    );
    expect(container.querySelector('a[aria-label="The stop in Slow South: 3 nights"]')).not.toBeNull();
  });

  it("shows the comments with who wrote them and whether they were edited", () => {
    mount(
      place({
        comments: [
          { id: "c1", author: { kind: "person", label: "Anna" }, text: "Lovely in the rain.", createdAt: "2026-11-02T09:00:00.000Z", updatedAt: "2026-11-02T09:00:00.000Z" },
          { id: "c2", author: { kind: "ai", label: "Assistant" }, text: "The baths open at 9.", createdAt: "2026-11-03T09:00:00.000Z", updatedAt: "2026-11-04T09:00:00.000Z" },
        ],
      }),
    );
    const list = container.querySelector('[aria-label="Comments on Bath"]')!;
    const items = [...list.querySelectorAll(":scope > li")];
    expect(items.map((li) => li.getAttribute("aria-label"))).toEqual(["Comment by Anna", "Comment by The assistant"]);
    expect(items[0]!.textContent).toContain("Lovely in the rain.");
    expect(items[0]!.textContent).not.toContain("edited");
    expect(items[1]!.textContent).toContain("edited");
    expect(container.querySelector('[aria-label="Actions for the comment by Anna"]')).not.toBeNull();
  });

  it("asks for some text before adding a comment", () => {
    mount(place({ comments: [] }));
    expect(text()).toContain("No comments yet.");
    const form = container.querySelector('form[aria-label="New comment"]') as HTMLFormElement;
    act(() => form.requestSubmit());
    expect(form.textContent).toContain("Write something first.");
  });

  it("has the ideas to change: Add an idea opens the form, and the title is required", () => {
    mount(place({ ideas: [] }));
    expect(text()).toContain("No ideas yet");
    act(() => button("Add an idea")!.click());
    const form = container.querySelector('form[aria-label="New idea"]') as HTMLFormElement;
    expect(form).not.toBeNull();
    act(() => form.requestSubmit());
    expect(form.textContent).toContain("Give the idea a title.");
  });

  it("can be deleted only when no itinerary uses it", () => {
    mount(place());
    expect(button("Delete Bath")).toBeUndefined();
    expect(text()).toContain("Bath can be deleted once no itinerary uses it: now “Slow South” and “West Country” do.");
    mount(place({ usedIn: [] }));
    expect(text()).toContain("Not used in an itinerary");
    expect(button("Delete Bath")).toBeDefined();
  });
});

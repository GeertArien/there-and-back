// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { showViewTabs, VIEWS, type TripViewDef } from "@/lib/views";
import { ViewSwitcher } from "./TripShell";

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

const mount = (views?: TripViewDef[]) =>
  act(() =>
    root.render(
      <MemoryRouter initialEntries={["/trips/t1/route/brief"]}>
        <ViewSwitcher tripId="t1" views={views} />
      </MemoryRouter>,
    ),
  );

const stays: TripViewDef = { path: "stays", label: "Stays", sections: [{ path: "overview", label: "Overview" }] };

describe("the trip's view tabs", () => {
  it("are not shown while Route is the only view", () => {
    expect(VIEWS.map((v) => v.label)).toEqual(["Route"]);
    expect(showViewTabs(VIEWS)).toBe(false);
    mount();
    expect(container.querySelector('nav[aria-label="Views"]')).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("come back once there is a second view, with the current one marked", () => {
    const two = [...VIEWS, stays];
    expect(showViewTabs(two)).toBe(true);
    mount(two);
    const nav = container.querySelector('nav[aria-label="Views"]')!;
    const links = [...nav.querySelectorAll("a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Route", "/trips/t1/route"],
      ["Stays", "/trips/t1/stays"],
    ]);
    expect(links[0]!.getAttribute("aria-current")).toBe("page");
    expect(links[1]!.getAttribute("aria-current")).toBeNull();
  });
});

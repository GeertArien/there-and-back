// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { KEYBOARD_PAUSE_MS, StarMark, StarPicker } from "./Stars";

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
  vi.useRealTimers();
});

const radios = () => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
const radio = (label: string) => radios().find((r) => r.getAttribute("aria-label") === label)!;
const checkedLabel = () => radios().find((r) => r.getAttribute("aria-checked") === "true")?.getAttribute("aria-label") ?? null;
const key = (target: Element, k: string) => act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

function mount(stars: number, onChange = vi.fn(), hint = false) {
  act(() => root.render(<StarPicker name="Bath" stars={stars} onChange={onChange} hint={hint} />));
  return onChange;
}

describe("the three-star control", () => {
  it("is a radio group named after the place, each star saying what it means", () => {
    mount(2);
    expect(container.querySelector('[role="radiogroup"]')!.getAttribute("aria-label")).toBe("Stars for Bath");
    expect(radios().map((r) => r.getAttribute("aria-label"))).toEqual(["1 star: maybe", "2 stars: want to", "3 stars: must see"]);
    expect(checkedLabel()).toBe("2 stars: want to");
    // One tab stop: the checked star.
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
  });

  it("a tap on the n-th star sets n; a tap on the current number clears it", () => {
    const onChange = mount(0);
    expect(checkedLabel()).toBeNull();
    expect(radios()[0]!.tabIndex).toBe(0);
    act(() => radio("2 stars: want to").click());
    expect(onChange).toHaveBeenLastCalledWith(2);

    const again = mount(2);
    act(() => radio("2 stars: want to").click());
    expect(again).toHaveBeenLastCalledWith(0);
    act(() => radio("3 stars: must see").click());
    expect(again).toHaveBeenLastCalledWith(3);
  });

  it("the arrow keys pick a number at once and save it once they pause: 0 → 3 is one change", () => {
    vi.useFakeTimers();
    const onChange = mount(0);
    const first = radios()[0]!;
    key(first, "ArrowRight");
    key(first, "ArrowRight");
    key(first, "ArrowRight");
    key(first, "ArrowRight"); // no further than 3
    expect(checkedLabel()).toBe("3 stars: must see");
    expect(document.activeElement).toBe(radio("3 stars: must see"));
    expect(onChange).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(KEYBOARD_PAUSE_MS));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(3);
  });

  it("left from one star clears them; a number key picks that number; Enter saves at once", () => {
    vi.useFakeTimers();
    const onChange = mount(1);
    key(radios()[0]!, "ArrowLeft");
    expect(checkedLabel()).toBeNull();
    act(() => vi.advanceTimersByTime(KEYBOARD_PAUSE_MS));
    expect(onChange).toHaveBeenLastCalledWith(0);

    const other = mount(1);
    key(radios()[0]!, "2");
    expect(checkedLabel()).toBe("2 stars: want to");
    // Enter or Space on the picked star: saved now, not cleared.
    act(() => radio("2 stars: want to").click());
    expect(other).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenLastCalledWith(2);
  });

  it("shows what the current number means, when asked to", () => {
    mount(3, vi.fn(), true);
    expect(container.textContent).toBe("Must see");
    mount(0, vi.fn(), true);
    expect(container.textContent).toBe("No stars");
  });
});

describe("the quiet stars after a name", () => {
  it("shows as many stars as the place has, and a label for screen readers; nothing without stars", () => {
    act(() => root.render(<StarMark stars={2} />));
    expect(container.querySelectorAll("svg")).toHaveLength(2);
    expect(container.textContent).toBe("(2 stars: want to)");
    act(() => root.render(<StarMark stars={0} />));
    expect(container.innerHTML).toBe("");
  });
});

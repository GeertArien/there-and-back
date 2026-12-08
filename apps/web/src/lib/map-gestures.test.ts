import { describe, expect, it } from "vitest";
import { gestureHint, mapHandlers, wheelAction } from "./map-gestures";

describe("when a map takes the page's gestures", () => {
  it("with a mouse: dragging always, the scroll wheel only once the map is activated", () => {
    expect(mapHandlers({ touchFirst: false, active: false })).toEqual({ dragging: true, touchZoom: true, wheel: false });
    expect(mapHandlers({ touchFirst: false, active: true })).toEqual({ dragging: true, touchZoom: true, wheel: true });
  });

  it("on a touch screen: one finger scrolls the page until the map is activated; pinching always works", () => {
    expect(mapHandlers({ touchFirst: true, active: false })).toEqual({ dragging: false, touchZoom: true, wheel: false });
    expect(mapHandlers({ touchFirst: true, active: true })).toEqual({ dragging: true, touchZoom: true, wheel: true });
  });

  it("the wheel scrolls the page over a map that is not active, unless Ctrl is held (or a trackpad pinches)", () => {
    expect(wheelAction({ active: false, ctrlKey: false })).toBe("page");
    expect(wheelAction({ active: false, ctrlKey: true })).toBe("zoom");
    expect(wheelAction({ active: true, ctrlKey: false })).toBe("zoom");
  });

  it("says how to use the map when a gesture went to the page", () => {
    expect(gestureHint("wheel")).toBe("Click the map to zoom with the scroll wheel");
    expect(gestureHint("touch-drag")).toBe("Tap the map to move it, or pinch to zoom");
  });
});

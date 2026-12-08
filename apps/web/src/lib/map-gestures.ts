// When a map may take the gestures that also scroll the page. A map in the
// middle of a page must not catch the scroll wheel or a finger that is
// scrolling past it, so the maps follow the "click to activate" pattern
// (as on embedded maps that say "click to interact"):
//
// - Until the map is activated, the scroll wheel scrolls the page; with
//   Ctrl (which is also what a trackpad pinch sends) it zooms the map. A
//   mouse can always drag the map, since dragging never scrolls a page.
// - On a touch screen one finger scrolls the page and two fingers pinch the
//   map; one finger moves the map only once it is activated.
// - A click or tap on the map, or keyboard focus, activates it; focus
//   leaving the map (a click or tap elsewhere, Tab away) ends it.
//
// Worked out here without Leaflet, so the rule can be tested.

export interface MapHandlers {
  /** Dragging the map with a mouse or one finger. */
  dragging: boolean;
  /** Pinching with two fingers. */
  touchZoom: boolean;
  /** The scroll wheel zooms without Ctrl. */
  wheel: boolean;
}

/** Which of the map's own gestures are on, for a device and whether the map is active. */
export function mapHandlers({ touchFirst, active }: { touchFirst: boolean; active: boolean }): MapHandlers {
  return { dragging: active || !touchFirst, touchZoom: true, wheel: active };
}

/** A turn of the scroll wheel over the map: zoom it, or leave it to the page (and say how to zoom). */
export function wheelAction({ active, ctrlKey }: { active: boolean; ctrlKey: boolean }): "zoom" | "page" {
  return active || ctrlKey ? "zoom" : "page";
}

/** The short hint shown over a map that was not activated, for what was just tried. */
export function gestureHint(tried: "wheel" | "touch-drag"): string {
  return tried === "wheel" ? "Click the map to zoom with the scroll wheel" : "Tap the map to move it, or pinch to zoom";
}

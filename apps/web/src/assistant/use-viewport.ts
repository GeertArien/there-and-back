import { useEffect, useState } from "react";

/**
 * The visible part of the page while `active`: its height and how far it is
 * scrolled. On a phone the on-screen keyboard shrinks the visual viewport but
 * not `100dvh` (iOS), so a full-height panel sized from this keeps its input
 * above the keyboard. null where the browser has no visualViewport.
 */
export function useVisualViewport(active: boolean): { height: number; top: number } | null {
  const [box, setBox] = useState<{ height: number; top: number } | null>(null);
  useEffect(() => {
    const vv = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!active || !vv) return;
    const update = () => setBox({ height: Math.round(vv.height), top: Math.round(vv.offsetTop) });
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [active]);
  return active ? box : null;
}

/** A device whose main pointer is a finger: Enter makes a new line there, the Send button sends. */
export function isTouchFirst(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

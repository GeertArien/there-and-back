import { useSyncExternalStore } from "react";

/** Tailwind's `lg`: from here the assistant sits beside the page instead of over it. */
export const WIDE_QUERY = "(min-width: 1024px)";

/** Whether a media query matches now, following changes (a resized window, a rotated tablet). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
    () => false,
  );
}

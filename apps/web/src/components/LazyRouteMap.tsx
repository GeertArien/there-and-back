import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { RouteShape } from "@/lib/route-shape";
import { cn } from "@/lib/utils";
import type { RouteMapProps } from "./RouteMap";

// Leaflet and its CSS load with the first map, not with the app.
const RouteMap = lazy(() => import("./RouteMap"));

/** Maps start loading this far before their card scrolls into view. */
const NEAR = "400px 0px";

type MapOptions = Omit<RouteMapProps, "shape" | "className">;

/**
 * A route map that mounts only once its place is near the viewport, so a
 * phone with six itineraries does not start six maps at once (and a map
 * hidden at this width, such as the Places map on a phone, never starts).
 * Until then (and while Leaflet loads) the space is held by a plain block of
 * the same size, so nothing shifts.
 *
 * `label` says the route in words. A still map is that picture and nothing
 * more (role img). An interactive one keeps the same described picture
 * underneath, and its zoom buttons and markers on top stay reachable for
 * keyboards and screen readers, which a role of img would hide.
 */
export function LazyRouteMap({
  shape,
  label,
  className,
  onActivate,
  ...options
}: { shape: RouteShape; label: string; className?: string; onActivate?: () => void } & MapOptions) {
  const holder = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = holder.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") {
      // Every current browser has it; without, show the map after this render.
      const timer = setTimeout(() => setNear(true), 0);
      return () => clearTimeout(timer);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: NEAR },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near]);

  if (!shape.bounds) return null;
  const map = near ? (
    <Suspense fallback={null}>
      <RouteMap shape={shape} className="absolute inset-0 rounded-[inherit]" {...options} />
    </Suspense>
  ) : null;

  if (options.interactive) {
    return (
      <div ref={holder} className={cn("relative isolate overflow-hidden rounded-lg bg-muted", className)}>
        <div role="img" aria-label={label} className="pointer-events-none absolute inset-0" />
        {map}
      </div>
    );
  }
  return (
    <div
      ref={holder}
      role="img"
      aria-label={label}
      // A still map in a card that opens somewhere: a click on it goes there too (the card's own link is for keyboards).
      onClick={
        onActivate
          ? (e) => {
              // The attribution's link is the map's own.
              if (!(e.target instanceof Element && e.target.closest("a"))) onActivate();
            }
          : undefined
      }
      className={cn("relative isolate overflow-hidden rounded-lg bg-muted", onActivate && "cursor-pointer", className)}
    >
      {map}
    </div>
  );
}

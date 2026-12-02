import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { RouteShape } from "@/lib/route-shape";
import { cn } from "@/lib/utils";

// Leaflet and its CSS load with the first map, not with the app.
const RouteMap = lazy(() => import("./RouteMap"));

/** Maps start loading this far before their card scrolls into view. */
const NEAR = "400px 0px";

/**
 * A route map that mounts only once its place is near the viewport, so a
 * phone with six itineraries does not start six maps at once. Until then (and
 * while Leaflet loads) the space is held by a plain block of the same size,
 * so nothing shifts. The map is decorative for screen readers: `label` says
 * the route in words.
 */
export function LazyRouteMap({ shape, label, className }: { shape: RouteShape; label: string; className?: string }) {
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
  return (
    <div
      ref={holder}
      role="img"
      aria-label={label}
      className={cn("relative isolate overflow-hidden rounded-lg bg-muted", className)}
    >
      {near ? (
        <Suspense fallback={null}>
          <RouteMap shape={shape} className="absolute inset-0" />
        </Suspense>
      ) : null}
    </div>
  );
}
